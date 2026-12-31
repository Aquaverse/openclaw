import type { PluginRegistry } from "./registry-types.js";

/** True only for the first occurrence in this registry. */
export function recordToolDiagnostic(
  registry: PluginRegistry,
  diagnostic: PluginRegistry["diagnostics"][number],
): boolean {
  if (
    !registry.diagnostics.some(
      (entry) =>
        entry.level === diagnostic.level &&
        entry.pluginId === diagnostic.pluginId &&
        entry.source === diagnostic.source &&
        entry.message === diagnostic.message,
    )
  ) {
    registry.diagnostics.push(diagnostic);
    return true;
  }
  return false;
}

// These two legacy extensions supply equivalent fallback names. Preserve manifest
// precedence among admitted factories. Never shadow a core tool or a third owner.
export function describeToolConflict(
  entry: { pluginId: string; source: string },
  active: { pluginId: string; source: string } | undefined,
  toolName: string,
) {
  if (
    (toolName === "gmail_message_get" || toolName === "gmail_message_send") &&
    ((entry.pluginId === "gmail" && active?.pluginId === "tangleclaw-google-oauth") ||
      (entry.pluginId === "tangleclaw-google-oauth" && active?.pluginId === "gmail"))
  ) {
    return undefined;
  }
  return [
    `plugin tool name conflict (${entry.pluginId}): ${toolName}`,
    active ? `activePlugin=${active.pluginId}` : "activeOwner=preexisting",
    `skippedPlugin=${entry.pluginId}`,
    ...(active ? [`activeSource=${JSON.stringify(active.source)}`] : []),
    `skippedSource=${JSON.stringify(entry.source)}`,
    "resolution=keep_first",
  ].join(" ");
}
