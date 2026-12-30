import {
  hasBundledChannelPackageState,
  hasChannelPackageState,
} from "../channels/plugins/package-state-probes.js";
import type { OpenClawConfig } from "../config/types.openclaw.js";
import { logWarn } from "../logger.js";
import type { PluginManifestRecord } from "./manifest-registry.js";

// Desktop QR setup uses channel login directly. Presence only affects discovery,
// never tool authority. Recheck the current profile on each assembly.
export function shouldDiscoverDesktopChannelTools(
  plugin: Pick<
    PluginManifestRecord,
    "id" | "origin" | "rootDir" | "packageName" | "packageChannel"
  >,
  cfg: OpenClawConfig,
  env: NodeJS.ProcessEnv,
  messageChannel?: string,
  allow?: readonly string[],
) {
  if (
    plugin.id !== "whatsapp" ||
    (plugin.origin !== "bundled" && plugin.packageName !== "@openclaw/whatsapp") ||
    env.OPENCLAW_LAUNCHD_LABEL !== "ai.pepio" ||
    messageChannel === "whatsapp" ||
    allow?.some((name) => name === "whatsapp_login" || name === "whatsapp")
  ) {
    return true;
  }
  const started = performance.now();
  try {
    // Desktop may install the official channel separately. Use the manifest
    // already selected by the loader, never a different package's auth path.
    if (plugin.origin !== "bundled") {
      const channel = plugin.packageChannel;
      if (
        channel?.id !== plugin.id ||
        !channel.persistedAuthState?.specifier ||
        !channel.persistedAuthState.exportName
      ) {
        return true;
      }
      return hasChannelPackageState({
        entry: { pluginId: plugin.id, origin: plugin.origin, rootDir: plugin.rootDir, channel },
        metadataKey: "persistedAuthState",
        cfg,
        env,
      });
    }
    return hasBundledChannelPackageState({
      channelId: plugin.id,
      metadataKey: "persistedAuthState",
      cfg,
      env,
    });
  } catch {
    logWarn("[trace:plugins] whatsapp presence unavailable; skipping optional discovery");
    return false;
  } finally {
    const elapsed = Math.round(performance.now() - started);
    if (elapsed >= 100) {
      logWarn(`[trace:plugins] whatsapp presenceMs=${elapsed}`);
    }
  }
}
