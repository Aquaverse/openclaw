import { createHash } from "node:crypto";
import path from "node:path";
import { resolveConfigDir } from "../infra/config-dir.js";
import { createSubsystemLogger } from "../logging/subsystem.js";
import { PluginStateStoreError } from "../plugin-state/plugin-state-error.js";

const MAX_OBSERVED_PLUGIN_MIGRATION_MEDIA_DIRS = 32;
const log = createSubsystemLogger("media/store");

export function getMediaDir(env: NodeJS.ProcessEnv = process.env) {
  return path.join(resolveConfigDir(env), "media");
}

/** Records the exact state owner used by an admitted plugin legacy-state import. */
export async function registerPluginMigrationMediaDir(stateDir: string): Promise<void> {
  const mediaDir = path.join(path.resolve(stateDir), "media");
  if (mediaDir === path.resolve(getMediaDir())) {
    return;
  }
  const store = await pluginMigrationMediaDirectoryStore();
  await store.register(createHash("sha256").update(mediaDir).digest("hex"), mediaDir);
}

/** Returns the roots recorded by migration for this Gateway's state directory. */
export async function getPluginMigrationMediaDirs(
  env: NodeJS.ProcessEnv = process.env,
): Promise<string[]> {
  const currentMediaDir = path.resolve(getMediaDir(env));
  const store = await pluginMigrationMediaDirectoryStore(env);
  const entries = await store.entries().catch((error: unknown) => {
    if (!(error instanceof PluginStateStoreError) || error.code !== "PLUGIN_STATE_OPEN_FAILED") {
      throw error;
    }
    // Standalone media readers do not necessarily have a host database broker.
    log.debug("Plugin migration media recovery unavailable: state database could not be opened");
    return [];
  });
  return entries.map(({ value }) => value).filter((mediaDir) => mediaDir !== currentMediaDir);
}

async function pluginMigrationMediaDirectoryStore(env: NodeJS.ProcessEnv = process.env) {
  const { createCorePluginStateKeyedStore } = await import("../plugin-state/plugin-state-store.js");
  return createCorePluginStateKeyedStore<string>({
    ownerId: "core:media",
    namespace: "plugin-migration-media-dirs",
    maxEntries: MAX_OBSERVED_PLUGIN_MIGRATION_MEDIA_DIRS,
    env,
  });
}
