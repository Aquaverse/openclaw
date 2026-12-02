import path from "node:path";
import { resolveConfigDir } from "../infra/config-dir.js";

const MAX_OBSERVED_PLUGIN_MIGRATION_MEDIA_DIRS = 32;
const observedPluginMigrationMediaDirs = new Set<string>();

export function getMediaDir(env: NodeJS.ProcessEnv = process.env) {
  return path.join(resolveConfigDir(env), "media");
}

/** Records the exact state owner used by an admitted plugin legacy-state import. */
export function registerPluginMigrationMediaDir(stateDir: string): void {
  const mediaDir = path.join(path.resolve(stateDir), "media");
  observedPluginMigrationMediaDirs.delete(mediaDir);
  observedPluginMigrationMediaDirs.add(mediaDir);
  while (observedPluginMigrationMediaDirs.size > MAX_OBSERVED_PLUGIN_MIGRATION_MEDIA_DIRS) {
    const oldest = observedPluginMigrationMediaDirs.values().next().value;
    if (oldest === undefined) {
      break;
    }
    observedPluginMigrationMediaDirs.delete(oldest);
  }
}

/** Returns only plugin migration media roots observed by this Gateway process. */
export function getPluginMigrationMediaDirs(env: NodeJS.ProcessEnv = process.env): string[] {
  const currentMediaDir = path.resolve(getMediaDir(env));
  return [...observedPluginMigrationMediaDirs].filter((mediaDir) => mediaDir !== currentMediaDir);
}
