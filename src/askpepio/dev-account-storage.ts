import { createHash, randomBytes } from "node:crypto";
import { existsSync, lstatSync, readFileSync } from "node:fs";
import {
  link,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { openNodeSqliteDatabase } from "../infra/node-sqlite.js";

const userIdPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

// Publish a complete record without replacing the first account, even after a restart.
async function claim(directory: string, id: string) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const record = path.join(directory, "browser-owner");
  const pending = await mkdtemp(path.join(directory, ".claim-"));
  try {
    const file = path.join(pending, "owner");
    await writeFile(file, id + "\n" + randomBytes(32).toString("hex"), { mode: 0o600 });
    try {
      await link(file, record);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
        throw error;
      }
    }
    const [user = "", secret = ""] = (await readFile(record, "utf8")).trim().split("\n");
    if (!/^[a-f0-9-]{36}$/.test(user) || !/^[a-f0-9]{64}$/.test(secret)) {
      throw new Error("开发账号归属记录无效。");
    }
    return { user, secret };
  } finally {
    await rm(pending, { recursive: true, force: true });
  }
}

// Boot-only registration, before the selected Gateway starts. A unique path binds
// the original data exactly once, including when an older login already claimed it.
function registerDevAccount(registry: string, user: string): string {
  const db = openNodeSqliteDatabase(path.join(registry, "accounts.sqlite"));
  try {
    db.exec(`PRAGMA busy_timeout=5000;
      BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS dev_accounts (
        ap_user_id TEXT PRIMARY KEY NOT NULL,
        state_path TEXT NOT NULL UNIQUE
      );`);
    if (!db.prepare("SELECT 1 FROM dev_accounts WHERE state_path = '.'").get()) {
      // Upgrade the browser-only ownership record before registering the caller.
      let first = user;
      try {
        const record = readFileSync(path.join(registry, "browser-owner"), "utf8");
        const [id, secret] = record.trim().split("\n");
        if (!id || !userIdPattern.test(id) || !secret || !/^[0-9a-f]{64}$/.test(secret)) {
          throw new Error("原开发目录的归属记录无效。");
        }
        first = id;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
          throw error;
        }
      }
      db.prepare("INSERT INTO dev_accounts (ap_user_id,state_path) VALUES (?, '.')").run(first);
    }
    db.prepare("INSERT INTO dev_accounts VALUES (?, ?) ON CONFLICT(ap_user_id) DO NOTHING").run(
      user,
      "accounts/" + user,
    );
    const relative = db
      .prepare("SELECT state_path FROM dev_accounts WHERE ap_user_id = ?")
      .get(user)?.state_path;
    if (relative !== "." && relative !== "accounts/" + user) {
      throw new Error("开发账号路径记录无效。");
    }
    db.exec("COMMIT");
    return relative;
  } finally {
    db.close();
  }
}

// Older dev builds persisted some absolute paths. Only a migrated account gets
// a compatibility link; its actual files now live under the development root.
async function relocateOldWorkspace(previous: string, state: string, user: string) {
  const old = lstatSync(previous, { throwIfNoEntry: false });
  if (!old) {
    return;
  }
  if (old.isSymbolicLink() && (await realpath(previous)) === (await realpath(state))) {
    return;
  }
  if (
    !old.isDirectory() ||
    (await readFile(path.join(previous, "desktop-account", "browser-owner"), "utf8")).split(
      "\n",
    )[0] !== user
  ) {
    throw new Error("旧开发目录与账号归属不一致。");
  }
  if (lstatSync(state, { throwIfNoEntry: false })) {
    throw new Error("新旧开发目录同时存在，请检查后再登录。");
  }
  await rename(previous, state);
  try {
    await symlink(state, previous, "dir");
  } catch (error) {
    await rename(state, previous);
    throw error;
  }
}

export async function selectDevWorkspace(legacy: string, user: string, env: NodeJS.ProcessEnv) {
  if (!userIdPattern.test(user)) {
    throw new Error("开发账号 ID 无效。");
  }
  const registry = path.join(legacy, "desktop-account");
  await mkdir(registry, { recursive: true, mode: 0o700 });
  const relative = registerDevAccount(registry, user);
  const state = path.join(legacy, relative);
  if (relative !== ".") {
    await mkdir(path.dirname(state), { recursive: true, mode: 0o700 });
    await relocateOldWorkspace(legacy + "-ap-" + user, state, user);
  }
  const binding = await claim(path.join(state, "desktop-account"), user);
  if (binding.user !== user) {
    throw new Error("开发目录与账号归属不一致。");
  }
  return { env: workspaceEnvironment(env, state, relative), secret: binding.secret };
}

function workspaceEnvironment(env: NodeJS.ProcessEnv, state: string, relative: string) {
  const next = { ...env };
  if (relative !== ".") {
    next.ASKPEPIO_DEV_DEVICE_ROOT = env.OPENCLAW_STATE_DIR;
    next.OPENCLAW_STATE_DIR = state;
    next.OPENCLAW_CONFIG_PATH = path.join(state, "openclaw.json");
    next.OPENCLAW_WORKSPACE_DIR = path.join(state, "workspace");
    delete next.OPENCLAW_AGENT_DIR;
    delete next.PI_CODING_AGENT_DIR;
    delete next.OPENCLAW_OAUTH_DIR;
  }
  return next;
}

// Logout already rotates the browser-owner secret before stopping the Gateway.
// Binding the selection to that secret also invalidates it if the launcher was killed.
export function rememberDevWorkspace(
  legacy: string,
  accounts: string,
  user: string,
  secret: string,
) {
  const db = openNodeSqliteDatabase(path.join(legacy, "desktop-account", "accounts.sqlite"));
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS dev_active_workspace (
      singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
      accounts_url TEXT NOT NULL,
      ap_user_id TEXT NOT NULL,
      secret_hash TEXT NOT NULL
    )`);
    db.prepare("INSERT OR REPLACE INTO dev_active_workspace VALUES (1, ?, ?, ?)").run(
      accounts,
      user,
      createHash("sha256").update(secret).digest("hex"),
    );
  } finally {
    db.close();
  }
}

export function restoreDevWorkspace(legacy: string, accounts: string, env: NodeJS.ProcessEnv) {
  const file = path.join(legacy, "desktop-account", "accounts.sqlite");
  if (!existsSync(file)) {
    return undefined;
  }
  const db = openNodeSqliteDatabase(file, { readOnly: true });
  try {
    if (
      !db
        .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='dev_active_workspace'")
        .get()
    ) {
      return undefined;
    }
    const row = db
      .prepare(`SELECT ap_user_id, state_path, secret_hash
      FROM dev_active_workspace JOIN dev_accounts USING (ap_user_id)
      WHERE singleton=1 AND accounts_url=?`)
      .get(accounts);
    if (!row || typeof row.ap_user_id !== "string" || !userIdPattern.test(row.ap_user_id)) {
      return undefined;
    }
    const relative = row.state_path;
    if (
      typeof relative !== "string" ||
      (relative !== "." && relative !== "accounts/" + row.ap_user_id)
    ) {
      return undefined;
    }
    const state = path.join(legacy, relative);
    const record = path.join(state, "desktop-account", "browser-owner");
    if (!existsSync(record)) {
      return undefined;
    }
    const [id, secret] = readFileSync(record, "utf8").trim().split("\n");
    if (
      id !== row.ap_user_id ||
      !secret ||
      createHash("sha256").update(secret).digest("hex") !== row.secret_hash
    ) {
      return undefined;
    }
    return workspaceEnvironment(env, state, relative);
  } finally {
    db.close();
  }
}
