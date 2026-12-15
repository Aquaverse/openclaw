// Seed an isolated development workspace with the product modules enabled on this installation.
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { isRecord } from "@openclaw/normalization-core/record-coerce";
import JSON5 from "json5";

async function nexusEntry(env: NodeJS.ProcessEnv) {
  const file = env.OPENCLAW_CONFIG_PATH || path.join(env.OPENCLAW_STATE_DIR!, "openclaw.json");
  const raw = await readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") {
      return "{}";
    }
    throw error;
  });
  const parsed: unknown = JSON5.parse(raw);
  const plugins = isRecord(parsed) && parsed.plugins;
  const entries = isRecord(plugins) && plugins.entries;
  return isRecord(entries) ? entries["nexus-agent-core"] : undefined;
}

export async function seedDevWorkspaceFeatures(
  base: NodeJS.ProcessEnv,
  selected: NodeJS.ProcessEnv,
  cwd: string,
  signal: AbortSignal,
) {
  if (
    base.OPENCLAW_STATE_DIR === selected.OPENCLAW_STATE_DIR ||
    (await nexusEntry(selected)) !== undefined
  ) {
    return;
  }
  const template = await nexusEntry(base);
  if (!isRecord(template) || template.enabled !== true) {
    return;
  }
  // Account-specific configuration can contain paths and credentials. Only these
  // product switches are portable between accounts.
  const config: Record<string, boolean> = {};
  if (isRecord(template.config)) {
    for (const feature of [
      "worksEnabled",
      "decisionsEnabled",
      "claimsEnabled",
      "preferencesEnabled",
      "watchersEnabled",
      "vaultEnabled",
      "goalsEnabled",
      "evidenceBlobsEnabled",
    ]) {
      const value = template.config[feature];
      if (typeof value === "boolean") {
        config[feature] = value;
      }
    }
  }
  await promisify(execFile)(
    process.execPath,
    [
      path.join(cwd, "openclaw.mjs"),
      "--profile",
      "dev",
      "config",
      "set",
      "plugins.entries.nexus-agent-core",
      JSON.stringify({ enabled: true, config }),
      "--strict-json",
    ],
    { cwd, env: selected, signal },
  );
}
