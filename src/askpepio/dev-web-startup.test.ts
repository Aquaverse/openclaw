import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { connect } from "node:net";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { openNodeSqliteDatabase } from "../infra/node-sqlite.js";
import { browserSessionProof } from "./browser-session.js";
import { rememberDevWorkspace, selectDevWorkspace } from "./dev-account-storage.js";
import { prepareDevWebAccount, runDevWebAccounts } from "./dev-web-startup.js";

it("keeps the existing dev data with exactly one verified user and reopens each user's own state", async () => {
  const legacy = await mkdtemp(path.join(os.tmpdir(), "askpepio-dev-"));
  const users = [randomUUID(), randomUUID()] as const;
  const env = {
    OPENCLAW_STATE_DIR: legacy,
    OPENCLAW_CONFIG_PATH: path.join(legacy, "openclaw.json"),
  };
  try {
    await writeFile(path.join(legacy, "existing-task"), "legacy");
    const sessions = await Promise.all(users.map((user) => selectDevWorkspace(legacy, user, env)));
    expect(sessions.filter((session) => session.env.OPENCLAW_STATE_DIR === legacy)).toHaveLength(1);
    for (const [index, session] of sessions.entries()) {
      const user = users[index];
      if (!user) {
        throw new Error("Missing test user");
      }
      const again = await selectDevWorkspace(legacy, user, env);
      expect(again).toEqual(session);
      if (session.env.OPENCLAW_STATE_DIR === legacy) {
        expect(await readFile(path.join(legacy, "existing-task"), "utf8")).toBe("legacy");
      } else {
        const state = path.join(legacy, "accounts", user);
        expect(session.env.OPENCLAW_STATE_DIR).toBe(state);
        expect(session.env.OPENCLAW_CONFIG_PATH).toBe(path.join(state, "openclaw.json"));
        expect(session.env.OPENCLAW_WORKSPACE_DIR).toBe(path.join(state, "workspace"));
        await expect(readFile(path.join(state, "existing-task"))).rejects.toMatchObject({
          code: "ENOENT",
        });
      }
    }
    expect(new Set(sessions.map((session) => session.secret)).size).toBe(2);
  } finally {
    await rm(legacy, { recursive: true, force: true });
  }
});

it("imports the recorded owner even if B logs in first after upgrade, and keeps A/B/C assignments across logins", async () => {
  const base = await mkdtemp(path.join(os.tmpdir(), "askpepio-layout-"));
  const root = path.join(base, ".openclaw-dev");
  const [a, b, c] = [randomUUID(), randomUUID(), randomUUID()] as const;
  const oldB = root + "-ap-" + b;
  const newB = path.join(root, "accounts", b);
  try {
    for (const [dir, id] of [
      [root, a],
      [oldB, b],
    ] as const) {
      await mkdir(path.join(dir, "desktop-account"), { recursive: true });
      await writeFile(path.join(dir, "desktop-account/browser-owner"), id + "\n" + "a".repeat(64));
      await writeFile(path.join(dir, "existing-task"), id);
    }
    for (const user of [b, a, b, a, c, a]) {
      const session = await selectDevWorkspace(root, user, { OPENCLAW_STATE_DIR: root });
      const dir = session.env.OPENCLAW_STATE_DIR!;
      expect(dir).toBe(user === a ? root : path.join(root, "accounts", user));
      if (user !== c) {
        expect(await readFile(path.join(dir, "existing-task"), "utf8")).toBe(user);
      } else {
        await expect(readFile(path.join(dir, "existing-task"))).rejects.toMatchObject({
          code: "ENOENT",
        });
      }
    }
    expect(await realpath(oldB)).toBe(await realpath(newB));
    const registry = openNodeSqliteDatabase(path.join(root, "desktop-account", "accounts.sqlite"), {
      readOnly: true,
    });
    try {
      expect(
        registry.prepare("SELECT ap_user_id, state_path FROM dev_accounts ORDER BY rowid").all(),
      ).toEqual([
        { ap_user_id: a, state_path: "." },
        { ap_user_id: b, state_path: "accounts/" + b },
        { ap_user_id: c, state_path: "accounts/" + c },
      ]);
    } finally {
      registry.close();
    }
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

it("resumes the last verified workspace on normal restarts and forgets it on explicit logout", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "askpepio-resume-"));
  const accounts = "https://accounts.example.test";
  const options = {
    cwd: root,
    args: ["--dev", "gateway"],
    env: {
      OPENCLAW_STATE_DIR: root,
      ASK_PEPIO_ACCOUNTS_BASE_URL: accounts,
      OPENCLAW_INSTALLER_DEFAULT_AI_BASE_URL: "https://models.example.test/v1",
    },
    signal: new AbortController().signal,
  };
  // An aborted login listener lets us distinguish a fresh OTP flow from a resume.
  const requiresLogin = (env = options.env) =>
    prepareDevWebAccount({
      ...options,
      env,
      signal: AbortSignal.abort(new Error("login required")),
    });
  try {
    const a = randomUUID();
    const b = randomUUID();
    const first = await selectDevWorkspace(root, a, options.env);
    await expect(requiresLogin()).rejects.toThrow("login required");
    rememberDevWorkspace(root, accounts, a, first.secret);
    expect(await prepareDevWebAccount(options)).toEqual(first.env);

    const second = await selectDevWorkspace(root, b, options.env);
    rememberDevWorkspace(root, accounts, b, second.secret);
    for (let restart = 0; restart < 2; restart++) {
      expect(await runDevWebAccounts(options, async (env) => env.OPENCLAW_STATE_DIR)).toBe(
        path.join(root, "accounts", b),
      );
    }
    await expect(
      requiresLogin({ ...options.env, ASK_PEPIO_ACCOUNTS_BASE_URL: "https://other.example.test" }),
    ).rejects.toThrow("login required");
    // The logout endpoint replaces this record before stopping the child.
    await writeFile(
      path.join(second.env.OPENCLAW_STATE_DIR!, "desktop-account", "browser-owner"),
      b + "\n" + randomBytes(32).toString("hex"),
    );
    await expect(requiresLogin()).rejects.toThrow("login required");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it.each([
  { enterprise: false, models: ["fixture"] },
  { enterprise: true, models: ["fixture"] },
  { enterprise: true, models: [] },
])(
  "hands the verified browser off with an idle connection (enterprise=$enterprise, models=$models)",
  async ({ enterprise, models }) => {
    const root = await mkdtemp(path.join(os.tmpdir(), "askpepio-browser-handoff-"));
    const accounts = "https://accounts.example.test";
    const request = globalThis.fetch;
    const user = randomUUID();
    const service = vi.fn(async () =>
      Response.json({
        ...(enterprise
          ? { instance_id: randomUUID(), refresh_token: "device-refresh-fixture" }
          : {}),
        ap_user_id: user,
        email: "dev@example.org",
        virtual_key: "fixture",
        models,
        browser_refresh_token: "fixture",
        access_expires_at: null,
        refresh_expires_at: null,
        access_refresh_left_days: 0,
      }),
    );
    const pending = Promise.withResolvers<void>();
    if (enterprise) {
      service.mockImplementationOnce(async () => {
        pending.resolve();
        return Response.json({ claim: "pending", retry_after_seconds: 1 }, { status: 202 });
      });
    }
    vi.stubGlobal("fetch", service);
    vi.doMock("../commands/control-ui-handoff.js", () => ({
      issueControlUiBrowserHandoff: async () => ({ browserUrl: "http://localhost/#fixture" }),
    }));
    const controller = new AbortController();
    const listening = Promise.withResolvers<string>();
    const log = vi.spyOn(console, "error").mockImplementation((message) => {
      const origin = String(message).match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
      if (origin) {
        listening.resolve(origin);
      }
    });
    let idle: ReturnType<typeof connect> | undefined;
    try {
      await mkdir(path.join(root, "scripts"));
      await writeFile(path.join(root, "scripts/mac-default-provider-setup.sh"), "exit 0\n");
      const handoff = prepareDevWebAccount({
        cwd: root,
        env: {
          OPENCLAW_STATE_DIR: root,
          ASK_PEPIO_ACCOUNTS_BASE_URL: accounts,
          OPENCLAW_INSTALLER_DEFAULT_AI_BASE_URL: "https://models.example.test/v1",
        },
        args: ["--port", "0"],
        signal: controller.signal,
      });
      const origin = await Promise.race([
        listening.promise,
        handoff.then(() => {
          throw new Error("Expected login listener");
        }),
      ]);
      idle = connect(Number(new URL(origin).port), "127.0.0.1");
      await once(idle, "connect");
      const probe = await request(origin + "/startupz");
      expect(probe.status).toBe(503);
      const submission = request(origin + "/__askpepio/login", {
        method: "POST",
        headers: { origin },
        body: new URLSearchParams({ challenge: "fixture", code: "123456" }),
      });
      if (enterprise) {
        await pending.promise;
        expect((await request(origin + "/startupz")).status).toBe(503);
        await expect(
          readFile(path.join(root, "desktop-account", "dev-session")),
        ).rejects.toMatchObject({ code: "ENOENT" });
      }
      const response = await submission;
      expect(await response.text()).toContain("data-workspace");
      expect(response.headers.has("Set-Cookie")).toBe(true);
      expect((await handoff).OPENCLAW_STATE_DIR).toBe(root);
      const record = await readFile(path.join(root, "desktop-account", "browser-owner"), "utf8");
      expect(record.split("\n").slice(3)).toEqual([
        accounts,
        expect.stringMatching(/^[a-f0-9]{64}$/),
        expect.stringMatching(/^[a-f0-9]{64}$/),
        browserSessionProof("fixture", "privacy"),
        browserSessionProof("fixture", "directory"),
      ]);
      expect(record).not.toContain("fixture");
      expect(service).toHaveBeenCalledTimes(enterprise ? 2 : 1);
      if (enterprise) {
        expect(await readFile(path.join(root, "desktop-account", "device-id"), "utf8")).toBe(
          await readFile(path.join(root, "device-id"), "utf8"),
        );
        expect(
          (await readFile(path.join(root, "desktop-account", "dev-session"))).includes(
            "device-refresh-fixture",
          ),
        ).toBe(false);
      }
    } finally {
      idle?.destroy();
      controller.abort();
      vi.doUnmock("../commands/control-ui-handoff.js");
      log.mockRestore();
      vi.unstubAllGlobals();
      await rm(root, { recursive: true, force: true });
    }
  },
);

it("restores the Nexus sidebar for an existing isolated account without importing another account's settings", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "askpepio-resume-sidebar-"));
  const accounts = "https://accounts.example.test";
  const env = {
    OPENCLAW_STATE_DIR: root,
    ASK_PEPIO_ACCOUNTS_BASE_URL: accounts,
    OPENCLAW_INSTALLER_DEFAULT_AI_BASE_URL: "https://models.example.test/v1",
  };
  try {
    await selectDevWorkspace(root, randomUUID(), env);
    const user = randomUUID();
    const selected = await selectDevWorkspace(root, user, env);
    rememberDevWorkspace(root, accounts, user, selected.secret);
    await writeFile(
      path.join(root, "openclaw.json"),
      JSON.stringify({
        plugins: {
          entries: {
            "nexus-agent-core": {
              enabled: true,
              config: {
                worksEnabled: true,
                vaultEnabled: true,
                goalsEnabled: false,
                approvalTimeoutMs: 9000,
              },
            },
          },
        },
      }),
    );
    const file = selected.env.OPENCLAW_CONFIG_PATH!;
    await writeFile(file, "{}");
    const run = () =>
      runDevWebAccounts(
        {
          cwd: process.cwd(),
          env,
          args: ["--dev", "gateway"],
          signal: new AbortController().signal,
        },
        async () => JSON.parse(await readFile(file, "utf8")).plugins.entries["nexus-agent-core"],
      );
    expect(await run()).toEqual({
      enabled: true,
      config: {
        worksEnabled: true,
        vaultEnabled: true,
        goalsEnabled: false,
      },
    });
    await writeFile(
      file,
      JSON.stringify({ plugins: { entries: { "nexus-agent-core": { enabled: false } } } }),
    );
    expect(await run()).toEqual({ enabled: false });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 30000);
