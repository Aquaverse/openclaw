import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { connect } from "node:net";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { openNodeSqliteDatabase } from "../infra/node-sqlite.js";
import { rememberDevWorkspace, selectDevWorkspace } from "./dev-account-storage.js";
import { prepareDevWebAccount, runDevWebAccounts } from "./dev-web-startup.js";
import { readOrCreateDeviceId, validateDeviceCredential } from "./device-login.js";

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

it("hands the verified browser off even with an unused browser preconnection", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "askpepio-browser-handoff-"));
  const accounts = "https://accounts.example.test";
  const request = globalThis.fetch;
  const user = randomUUID();
  const sent: { path: string; device: string; claim?: string }[] = [];
  vi.stubGlobal("fetch", async (url: URL, init: RequestInit) => {
    if (typeof init.body !== "string") {
      throw new Error("Expected a JSON request");
    }
    const body = JSON.parse(init.body);
    sent.push({ path: url.pathname, device: body.device_id, claim: body.claim });
    if (url.pathname === "/v1/auth/login") {
      return Response.json({ claim: "test-claim", retry_after_seconds: 1 }, { status: 202 });
    }
    return Response.json({
      ap_user_id: user,
      email: "dev@example.org",
      instance_id: randomUUID(),
      binding_version: 1,
      key_action: "install",
      key_id: createHash("sha256").update("fixture").digest("hex"),
      virtual_key: "fixture",
      models: ["fixture"],
      refresh_token: "desktop",
      browser_refresh_token: "fixture",
      access_expires_at: null,
      refresh_expires_at: null,
      access_refresh_left_days: 0,
    });
  });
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
    const response = await request(origin + "/__askpepio/login", {
      method: "POST",
      headers: { origin },
      body: new URLSearchParams({ challenge: "fixture", code: "123456" }),
    });
    expect(await response.text()).toContain("data-workspace");
    expect(response.headers.has("Set-Cookie")).toBe(true);
    expect((await handoff).OPENCLAW_STATE_DIR).toBe(root);
    const device = (await readFile(path.join(root, "device-id"), "utf8")).trim();
    expect(device).toMatch(/^[a-f0-9-]{36}$/);
    expect(sent).toEqual([
      { path: "/v1/auth/login", device, claim: undefined },
      { path: "/v1/auth/login/result", device, claim: "test-claim" },
    ]);
    const record = await readFile(path.join(root, "desktop-account", "browser-owner"), "utf8");
    expect(record.split("\n").slice(3)).toEqual([
      accounts,
      expect.stringMatching(/^[a-f0-9]{64}$/),
    ]);
    expect(record).not.toContain("fixture");
  } finally {
    idle?.destroy();
    controller.abort();
    vi.doUnmock("../commands/control-ui-handoff.js");
    log.mockRestore();
    vi.unstubAllGlobals();
    await rm(root, { recursive: true, force: true });
  }
});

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

it("keeps the installation identity across concurrent sign-ins and fails closed on corrupt state", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "askpepio-device-"));
  try {
    const ids = await Promise.all(Array.from({ length: 8 }, () => readOrCreateDeviceId(root)));
    expect(new Set(ids).size).toBe(1);
    expect(await readOrCreateDeviceId(root)).toBe(ids[0]);
    await writeFile(path.join(root, "device-id"), "invalid");
    await expect(readOrCreateDeviceId(root)).rejects.toThrow("Invalid AskPepio installation ID");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("rejects a mismatched device key before updating the active profile", () => {
  const legacy = { virtual_key: "existing" };
  expect(() => validateDeviceCredential(legacy)).not.toThrow();
  expect(() => validateDeviceCredential({ ...legacy, instance_id: randomUUID() })).not.toThrow();
  expect(() => validateDeviceCredential({ ...legacy, key_id: "incomplete" })).toThrow(
    "Invalid device credential",
  );
  expect(() =>
    validateDeviceCredential({
      ...legacy,
      instance_id: randomUUID(),
      key_action: "install",
      binding_version: 1,
      key_id: createHash("sha256").update("another").digest("hex"),
    }),
  ).toThrow("Invalid device credential");
});
