// Read-only shortcut. Any non-literal configuration stays with the CLI config owner.
import { readFileSync } from "node:fs";
import { join } from "node:path";

const [prefix, plugin] = process.argv.slice(2);
function readEntries() {
  const file = join(prefix, "openclaw.json");
  const { OPENCLAW_CONFIG_PATH, OPENCLAW_STATE_DIR } = process.env;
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
  return entries;
}

function matches(entries, plugin, CLIENT_ID, CLIENT_SECRET) {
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
  const entries = readEntries();
  if (entries && plugin === "mail-presets") {
    // Compare both literal presets in a single runtime. Leave writes to the
    // individual scripts, including non-literal and missing configurations.
    const resources = process.argv[4];
    const readPreset = (name) => {
      try {
        const lines = readFileSync(join(resources, name + ".env"), "utf8").split("\n");
        return (key) =>
          lines
            .findLast((line) => line.startsWith(key + "="))
            ?.slice(key.length + 1)
            .replaceAll("\r", "");
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
        return () => undefined;
      }
    };
    const google = readPreset("google-workspace");
    const outlook = readPreset("outlook-mail");
    process.exitCode =
      matches(
        entries,
        "google-workspace",
        google("ASK_PEPIO_GMAIL_OAUTH_CLIENT_ID"),
        google("ASK_PEPIO_GMAIL_OAUTH_CLIENT_SECRET"),
      ) && matches(entries, "outlook-mail", outlook("ASK_PEPIO_OUTLOOK_OAUTH_CLIENT_ID"))
        ? 0
        : 1;
  } else {
    process.exitCode =
      entries && matches(entries, plugin, process.env.CLIENT_ID, process.env.CLIENT_SECRET) ? 0 : 1;
  }
} catch {
  process.exitCode = 1;
}
