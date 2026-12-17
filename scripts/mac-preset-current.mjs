// Read-only shortcut. Any non-literal configuration stays with the CLI config owner.
import { readFileSync } from "node:fs";
import { join } from "node:path";

const [prefix, plugin] = process.argv.slice(2);
function isCurrent() {
  const file = join(prefix, "openclaw.json");
  const { OPENCLAW_CONFIG_PATH, OPENCLAW_STATE_DIR, CLIENT_ID, CLIENT_SECRET } = process.env;
  if (
    (OPENCLAW_CONFIG_PATH && OPENCLAW_CONFIG_PATH !== file) ||
    (OPENCLAW_STATE_DIR && OPENCLAW_STATE_DIR !== prefix)
  ) {
    return false;
  }
  const raw = readFileSync(file, "utf8");
  if (raw.includes("$include") || raw.includes("${")) {
    return false;
  }
  const entries = JSON.parse(raw)?.plugins?.entries;
  if (!entries || typeof entries !== "object" || Array.isArray(entries)) {
    return false;
  }
  const entry = entries[plugin];
  if (plugin === "nexus-agent-core") {
    return Boolean(entry) && typeof entry === "object" && !Array.isArray(entry);
  }
  const google = plugin === "google-workspace";
  if (!google && plugin !== "outlook-mail") {
    return false;
  }
  if (!CLIENT_ID || (google && !CLIENT_SECRET)) {
    return entry === undefined || entry?.enabled === false;
  }
  return (
    entry?.enabled === true &&
    entry.config?.oauthClientId === CLIENT_ID &&
    (!google || entry.config?.oauthClientSecret === CLIENT_SECRET)
  );
}

try {
  process.exitCode = isCurrent() ? 0 : 1;
} catch {
  process.exitCode = 1;
}
