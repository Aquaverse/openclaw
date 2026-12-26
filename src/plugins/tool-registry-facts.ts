/** Index registered tools once per published registry and metadata view. */
import { createRuntimePluginManifestLookup } from "./active-runtime-registry.js";
import type { PluginMetadataManifestView } from "./plugin-metadata-snapshot.types.js";
import type { PluginRegistry, PluginToolRegistration } from "./registry-types.js";
import { getPluginRegistryState, getPluginRegistryVersion } from "./runtime-state.js";
import { getPluginRuntimeLoadContextState } from "./runtime/load-context-state.js";

type PluginToolRegistryFacts = {
  registrations: Map<string, PluginToolRegistration[]>;
  findOwner: ReturnType<typeof createRuntimePluginManifestLookup>;
  settledOutcomes: Set<string>;
};

const registryToolFacts = new WeakMap<
  PluginRegistry,
  {
    version: number | undefined;
    loaderIdentity: object | undefined;
    snapshots: WeakMap<
      PluginMetadataManifestView["plugins"],
      WeakMap<PluginMetadataManifestView["byPluginId"], PluginToolRegistryFacts>
    >;
  }
>();

export function preparePluginToolRegistry(
  registry: PluginRegistry,
  snapshot: PluginMetadataManifestView,
) {
  const version = getPluginRegistryVersion(registry);
  const loaderIdentity = getPluginRuntimeLoadContextState(registry)?.loaderCacheIdentity;
  // Registration is mutable until publication or loader completion. Metadata views can
  // differ within a generation; neither their source precedence nor turn authority is shared.
  const cacheable =
    !getPluginRegistryState()?.registrationContext &&
    (version !== undefined || loaderIdentity !== undefined);
  let generation = cacheable ? registryToolFacts.get(registry) : undefined;
  if (
    cacheable &&
    (!generation || generation.version !== version || generation.loaderIdentity !== loaderIdentity)
  ) {
    generation = { version, loaderIdentity, snapshots: new WeakMap() };
    registryToolFacts.set(registry, generation);
  }
  // Contract readers can project a fresh view around the same immutable metadata.
  let snapshots = generation?.snapshots.get(snapshot.plugins);
  if (generation && !snapshots) {
    snapshots = new WeakMap();
    generation.snapshots.set(snapshot.plugins, snapshots);
  }
  const cached = snapshots?.get(snapshot.byPluginId);
  if (cached) {
    return cached;
  }
  const registrations = new Map<string, PluginToolRegistration[]>();
  for (const entry of registry.tools) {
    const entries = registrations.get(entry.pluginId);
    if (entries) {
      entries.push(entry);
    } else {
      registrations.set(entry.pluginId, [entry]);
    }
  }
  const facts: PluginToolRegistryFacts = {
    registrations,
    findOwner: createRuntimePluginManifestLookup(registry, snapshot.plugins),
    settledOutcomes: new Set(
      registry.plugins
        .filter((record) => {
          const manifest = snapshot.byPluginId.get(record.id);
          return (
            (record.status === "disabled" || record.status === "error") &&
            manifest !== undefined &&
            record.origin === manifest.origin &&
            record.rootDir === manifest.rootDir &&
            record.source === manifest.source
          );
        })
        .map((record) => record.id),
    ),
  };
  snapshots?.set(snapshot.byPluginId, facts);
  return facts;
}
