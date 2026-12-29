import type { PluginWebSearchProviderEntry } from "./types.js";
import {
  prepareEnabledBundledWebSearchProviders,
  resolveBundledWebSearchProvidersFromPublicArtifacts,
  resolveEnabledBundledWebSearchProvidersFromPublicArtifacts,
} from "./web-provider-public-artifacts.js";
import {
  mapRegistryProviders,
  resolveBundledWebProviderResolutionConfig,
  resolveManifestDeclaredWebProviderCandidatePluginIds,
} from "./web-provider-resolution-shared.js";
import {
  resolvePluginWebProviders,
  type ResolvePluginWebProvidersParams,
  type ResolveRuntimeWebProvidersParams,
  type WebProviderRuntimeResolution,
} from "./web-provider-runtime-shared.js";

const providerResolution = {
  resolveBundledResolutionConfig: (params) =>
    resolveBundledWebProviderResolutionConfig({ ...params, contract: "webSearchProviders" }),
  resolveCandidatePluginIds: (params) =>
    resolveManifestDeclaredWebProviderCandidatePluginIds({
      ...params,
      contract: "webSearchProviders",
      configKey: "webSearch",
    }),
  mapRegistryProviders: ({ registry, onlyPluginIds }) =>
    mapRegistryProviders({ registry, entries: registry.webSearchProviders, onlyPluginIds }),
} satisfies WebProviderRuntimeResolution<PluginWebSearchProviderEntry>;

function resolveLazyBundledWebSearchProviders(
  params: Parameters<typeof resolveEnabledBundledWebSearchProvidersFromPublicArtifacts>[0],
): PluginWebSearchProviderEntry[] | null {
  return bindRuntimeFactories(
    params,
    resolveEnabledBundledWebSearchProvidersFromPublicArtifacts(params),
  );
}
function bindRuntimeFactories(
  params: Parameters<typeof resolveEnabledBundledWebSearchProvidersFromPublicArtifacts>[0],
  providers: PluginWebSearchProviderEntry[] | null,
) {
  return (
    providers?.map((provider) => {
      const lazyProvider = Object.assign({}, provider);
      lazyProvider.createTool = (context) => {
        // Public descriptors can have setup-only factories; execution belongs to the scoped registry.
        const runtime = resolvePluginWebProviders(
          { ...params, onlyPluginIds: [provider.pluginId] },
          providerResolution,
        ).find((entry) => entry.pluginId === provider.pluginId && entry.id === provider.id);
        return runtime?.createTool(context) ?? null;
      };
      return lazyProvider;
    }) ?? null
  );
}

export function resolvePluginWebSearchProviders(
  params: ResolvePluginWebProvidersParams,
): PluginWebSearchProviderEntry[] {
  return resolvePluginWebProviders(params, {
    ...providerResolution,
    resolveBundledPublicArtifactProviders: resolveBundledWebSearchProvidersFromPublicArtifacts,
  });
}

export function resolveRuntimeWebSearchProviders(
  params: ResolveRuntimeWebProvidersParams,
): PluginWebSearchProviderEntry[] {
  return resolvePluginWebProviders(params, {
    ...providerResolution,
    resolveBundledRuntimeArtifactProviders: resolveLazyBundledWebSearchProviders,
  });
}

/** Tool preparation can yield while registering cold providers. */
export async function prepareRuntimeWebSearchProviders(params: ResolveRuntimeWebProvidersParams) {
  return resolvePluginWebProviders(
    params,
    {
      ...providerResolution,
      prepareBundledRuntimeArtifactProviders: async (options) =>
        bindRuntimeFactories(options, await prepareEnabledBundledWebSearchProviders(options)),
    },
    true,
  );
}
