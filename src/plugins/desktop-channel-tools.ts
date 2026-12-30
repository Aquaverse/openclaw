import { hasBundledChannelPackageState } from "../channels/plugins/package-state-probes.js";
import type { OpenClawConfig } from "../config/types.openclaw.js";
import { logWarn } from "../logger.js";
import type { PluginManifestRecord } from "./manifest-registry.js";

// Desktop QR setup uses channel login directly. Presence only affects discovery,
// never tool authority. Recheck the current profile on each assembly.
export function shouldDiscoverDesktopChannelTools(
  plugin: Pick<PluginManifestRecord, "id" | "origin">,
  cfg: OpenClawConfig,
  env: NodeJS.ProcessEnv,
  channel?: string,
  allow?: readonly string[],
) {
  if (
    plugin.id !== "whatsapp" ||
    plugin.origin !== "bundled" ||
    env.OPENCLAW_LAUNCHD_LABEL !== "ai.pepio" ||
    channel === "whatsapp" ||
    allow?.some((name) => name === "whatsapp_login" || name === "whatsapp")
  ) {
    return true;
  }
  const started = performance.now();
  try {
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
