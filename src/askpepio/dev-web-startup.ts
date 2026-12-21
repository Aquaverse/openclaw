import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import os from "node:os";
import path from "node:path";
import { parseEnv, promisify } from "node:util";
import { hasErrnoCode } from "../infra/errno.js";
import { handleAskPepioBrowser } from "./browser-login.js";
import {
  rememberDevWorkspace,
  restoreDevWorkspace,
  selectDevWorkspace,
} from "./dev-account-storage.js";
import { saveDevCredential } from "./dev-instance.js";
import { seedDevWorkspaceFeatures } from "./dev-workspace-features.js";
import { deviceId } from "./enterprise-login.js";

async function activateWorkspace(
  login: Record<string, unknown>,
  legacy: string,
  env: NodeJS.ProcessEnv,
  cwd: string,
  base: string,
  provider: string,
  signal: AbortSignal,
) {
  const id = login.ap_user_id;
  const key = login.virtual_key;
  const models = login.models;
  if (
    typeof id !== "string" ||
    !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id) ||
    typeof key !== "string" ||
    !key ||
    !Array.isArray(models) ||
    !models.length ||
    !models.every((m) => typeof m === "string" && m.trim())
  ) {
    throw new Error("Invalid account response");
  }
  const user = id.toLowerCase();
  const { env: next, secret } = await selectDevWorkspace(legacy, user, env);
  const temp = await mkdtemp(path.join(os.tmpdir(), "askpepio-dev-login-"));
  try {
    const credential = path.join(temp, "credential");
    const catalog = path.join(temp, "models");
    await writeFile(credential, key, { mode: 0o600 });
    await writeFile(
      catalog,
      JSON.stringify({ models, model_configurations: login.model_configurations }),
      { mode: 0o600 },
    );
    await promisify(execFile)(
      "/bin/bash",
      [
        path.join(cwd, "scripts/mac-default-provider-setup.sh"),
        "--openclaw-bin",
        process.execPath,
        "--bundled-entrypoint",
        path.join(cwd, "openclaw.mjs"),
        "--profile",
        "dev",
        "--provider-id",
        provider,
        "--base-url",
        base,
        "--model-id",
        models[0],
        "--account-models-file",
        catalog,
        "--api-key-file",
        credential,
        "--skip-daemon",
      ],
      { cwd, env: next, signal },
    );
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
  if (typeof login.email === "string" && login.email) {
    const owner = path.join(next.OPENCLAW_STATE_DIR!, "desktop-account", "browser-owner");
    const fields = [user, secret, login.email];
    if (typeof login.instance_id === "string") {
      if (!env.ASK_PEPIO_ACCOUNTS_BASE_URL || typeof login.refresh_token !== "string") {
        throw new Error("Missing instance session");
      }
      await saveDevCredential(
        path.dirname(owner),
        secret,
        env.ASK_PEPIO_ACCOUNTS_BASE_URL.trim(),
        user,
        login.refresh_token,
      );
      const device = await deviceId(legacy, true);
      await writeFile(path.join(path.dirname(owner), "device-id"), device!, { mode: 0o600 });
    }
    if (typeof login.browser_refresh_token === "string" && env.ASK_PEPIO_ACCOUNTS_BASE_URL) {
      const digest = createHash("sha256")
        .update(Buffer.from([255]))
        .update("browser\0")
        .update(login.browser_refresh_token)
        .digest();
      fields.push(
        env.ASK_PEPIO_ACCOUNTS_BASE_URL.trim(),
        createHash("sha256").update("askpepio-share-v1:").update(digest).digest("hex"),
        createHash("sha256").update("askpepio-models-v1:").update(digest).digest("hex"),
      );
    }
    await writeFile(owner + ".pending", fields.join("\n"), { mode: 0o600 });
    await rename(owner + ".pending", owner);
  }
  return { env: next, secret, user };
}

export async function prepareDevWebAccount(options: {
  cwd: string;
  env: NodeJS.ProcessEnv;
  args: string[];
  signal: AbortSignal;
}): Promise<NodeJS.ProcessEnv> {
  const { cwd, env, args, signal } = options;
  const accounts = env.ASK_PEPIO_ACCOUNTS_BASE_URL?.trim();
  const legacy = env.OPENCLAW_STATE_DIR;
  if (!accounts || !legacy || new URL(accounts).protocol !== "https:") {
    throw new Error("开发登录需要 HTTPS 账号服务和开发状态目录。");
  }
  const settings: Record<string, string | undefined> = await readFile(
    path.join(cwd, "installer.env"),
    "utf8",
  ).then(parseEnv, (error: unknown) => {
    if (hasErrnoCode(error, "ENOENT")) {
      return {};
    }
    throw error;
  });
  const base =
    env.OPENCLAW_INSTALLER_DEFAULT_AI_BASE_URL || settings.OPENCLAW_INSTALLER_DEFAULT_AI_BASE_URL;
  const provider =
    env.OPENCLAW_INSTALLER_DEFAULT_AI_PROVIDER ||
    settings.OPENCLAW_INSTALLER_DEFAULT_AI_PROVIDER ||
    "vllm";
  if (!base) {
    throw new Error("请在 installer.env 设置 OPENCLAW_INSTALLER_DEFAULT_AI_BASE_URL。");
  }
  if (args.includes("--reset")) {
    throw new Error("已启用账号归属，请移除 --reset，避免清除已绑定的开发数据。");
  }
  const restored = restoreDevWorkspace(legacy, accounts, env);
  if (restored) {
    return { ...restored, OPENCLAW_INSTALLER_DEFAULT_AI_BASE_URL: base };
  }
  const portArg = args.indexOf("--port");
  const port = Number(
    args.find((arg) => arg.startsWith("--port="))?.slice(7) ??
      (portArg >= 0 ? args[portArg + 1] : (env.OPENCLAW_GATEWAY_PORT ?? 19001)),
  );
  let activating = false;
  let selected: NodeJS.ProcessEnv | undefined;
  await new Promise<void>((resolve, reject) => {
    const server = createServer((req, res) => {
      void handleRequest(req, res);
    });
    const handleRequest = async (req: IncomingMessage, res: ServerResponse) => {
      try {
        const pathname = new URL(req.url ?? "/", "http://localhost").pathname;
        if (
          !(await handleAskPepioBrowser(req, res, pathname, {
            accounts,
            deviceDirectory: legacy,
            activate: async (login, origin) => {
              if (activating) {
                throw new Error("另一个登录正在准备开发空间。");
              }
              activating = true;
              try {
                const result = await activateWorkspace(
                  login,
                  legacy,
                  env,
                  cwd,
                  base,
                  provider,
                  signal,
                );
                const { issueControlUiBrowserHandoff } =
                  await import("../commands/control-ui-handoff.js");
                const { browserUrl } = await issueControlUiBrowserHandoff(
                  { httpUrl: origin + "/", wsUrl: origin.replace(/^http/, "ws") },
                  result.env.OPENCLAW_STATE_DIR,
                );
                rememberDevWorkspace(legacy, accounts, result.user, result.secret);
                selected = result.env;
                return { secret: result.secret, fragment: new URL(browserUrl).hash };
              } catch {
                activating = false;
                console.error(
                  "[AskPepio] 开发空间准备失败。请检查开发目录权限、安装配置和本地 CLI。",
                );
                throw new Error("Could not prepare development workspace");
              } finally {
                // Logging out an activated enterprise instance pauses its Virtual Key.
                if ((!selected || !login.instance_id) && typeof login.refresh_token === "string") {
                  await fetch(new URL("/v1/auth/logout", accounts), {
                    method: "POST",
                    redirect: "error",
                    headers: { "content-type": "application/json" },
                    body: JSON.stringify({ refresh_token: login.refresh_token }),
                    signal: AbortSignal.timeout(5000),
                  }).catch(() => undefined);
                }
              }
            },
            ready: () => {
              server.close(() => resolve());
              // The verified response has finished. Browser preconnections must
              // not keep this temporary listener alive ahead of the Gateway.
              server.closeAllConnections();
            },
          }))
        ) {
          res.writeHead(503).end();
        }
      } catch {
        if (!res.headersSent) {
          res.writeHead(400);
        }
        res.end();
      }
    };
    const stop = () => {
      server.close();
      server.closeAllConnections();
      reject(new Error("开发登录已取消。"));
    };
    signal.throwIfAborted();
    signal.addEventListener("abort", stop, { once: true });
    server.once("close", () => signal.removeEventListener("abort", stop));
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      const address = server.address();
      const origin =
        "http://127.0.0.1:" + (address && typeof address === "object" ? address.port : port);
      console.error(
        `[AskPepio] 请打开 ${origin}/ 验证邮箱。退出或切换账号：${origin}/__askpepio/logout`,
      );
    });
  });
  if (!selected) {
    throw new Error("开发账号尚未验证。");
  }
  return { ...selected, OPENCLAW_INSTALLER_DEFAULT_AI_BASE_URL: base };
}

export async function runDevWebAccounts<T>(
  options: Parameters<typeof prepareDevWebAccount>[0],
  run: (env: NodeJS.ProcessEnv) => Promise<T>,
): Promise<T> {
  for (;;) {
    const env = await prepareDevWebAccount(options);
    await seedDevWorkspaceFeatures(options.env, env, options.cwd, options.signal);
    const binding = path.join(env.OPENCLAW_STATE_DIR!, "desktop-account", "browser-owner");
    const before = await readFile(binding, "utf8");
    const outcome = await run({ ...env, ASKPEPIO_DEV_WEB_MANAGED: "1" });
    if (options.signal.aborted) {
      return outcome;
    }
    const after = await readFile(binding, "utf8");
    // Only the authenticated logout rotates this user's secret. Ordinary stops exit normally.
    if (before === after || before.split("\n")[0] !== after.split("\n")[0]) {
      return outcome;
    }
  }
}
