import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { embeddedAgentLog } from "openclaw/plugin-sdk/agent-harness-registration";
import { sha256Hex } from "openclaw/plugin-sdk/node-crypto-runtime";
import { getCachedLiveCatalogValue } from "openclaw/plugin-sdk/provider-catalog-shared";
import { asOptionalRecord } from "openclaw/plugin-sdk/string-coerce-runtime";
import { fingerprintTokenAuthProfileCacheKey } from "./auth-cache-key.js";
import type { CodexAppServerClient } from "./client.js";
import {
  isCodexAppServerProxyLaunch,
  normalizeCodexAppServerArgs,
  readCodexAppServerConfigOptions,
} from "./launch-args.js";
import { listAllCodexAppServerModels } from "./models.js";
import type {
  CodexAppServerClientFactory,
  CodexAppServerClientOptions,
} from "./shared-client-options.js";

let discoveryRuntime:
  | Promise<typeof import("openclaw/plugin-sdk/provider-catalog-live-runtime")>
  | undefined;

type Catalog = { digest: string; file: string; models: Set<string>; expires: number };
const snapshots = new WeakMap<CodexAppServerClient, { scope: string; catalog: Catalog }>();

// The native catalog is process-local. Never share positive probes across a login or config change.
const nativeModels = new WeakMap<
  CodexAppServerClient,
  { revision: number; expires: number; models: Set<string> }
>();
async function hasModel(
  client: CodexAppServerClient,
  model: string,
  options: CodexAppServerClientOptions,
) {
  const revision = client.getModelCatalogRevision();
  const known = nativeModels.get(client);
  if (known?.revision === revision && known.expires > Date.now() && known.models.has(model)) {
    return true;
  }
  const result = await listAllCodexAppServerModels({
    includeHidden: true,
    request: <T>({
      method,
      requestParams,
    }: Parameters<import("./request.js").CodexAppServerScopedRequest>[0]) =>
      client.request<T>(method, requestParams, {
        signal: options.abandonSignal,
        timeoutMs: 5000,
        assertCurrent: options.assertCurrent,
      }),
  });
  const models = new Set(result.models.flatMap((row) => [row.model, row.id]));
  nativeModels.set(client, { revision, expires: Date.now() + 60_000, models });
  return models.has(model);
}

// model/list is a projection. Only the complete authenticated response contains native
// instructions and capability metadata. Codex reads model_catalog_json at process startup.
export async function acquireSubscriptionClient(
  original: CodexAppServerClient,
  options: CodexAppServerClientOptions,
  model: string,
  acquire: CodexAppServerClientFactory,
  release: (client: CodexAppServerClient) => void,
) {
  const start = options.startOptions;
  const auth = options.preparedAuth;
  const login = auth?.kind === "profile" ? auth.snapshot?.loginParams : undefined;
  const version = original.getServerVersion();
  if (
    !model ||
    !version ||
    auth?.kind !== "profile" ||
    login?.type !== "chatgptAuthTokens" ||
    start?.transport !== "stdio" ||
    start.commandSource !== "managed" ||
    start.homeScope === "user" ||
    options.runtimeArtifactMode ||
    options.expectedRuntimeArtifact ||
    isCodexAppServerProxyLaunch(start.args) ||
    readCodexAppServerConfigOptions(start.args).some(
      ({ name, value }) =>
        name === "-p" ||
        name === "--profile" ||
        /^\s*(model_catalog_json|openai_base_url|model_provider|chatgpt_base_url)\s*=/.test(
          value ?? "",
        ),
    )
  ) {
    return original;
  }
  const started = performance.now();
  const revision = original.getModelCatalogRevision();
  const scope = JSON.stringify([
    options.agentDir,
    auth.profileId,
    login.chatgptAccountId,
    version,
    revision,
    fingerprintTokenAuthProfileCacheKey(login.accessToken),
  ]);
  const assertCurrent = () => {
    options.abandonSignal?.throwIfAborted();
    options.assertCurrent?.();
    if (original.getModelCatalogRevision() !== revision || original.getCloseError()) {
      throw new Error("Codex catalog owner changed during discovery");
    }
  };
  let replacement: CodexAppServerClient | undefined;
  let outcome = "native";
  let status: number | undefined;
  try {
    const present = await hasModel(original, model, options);
    assertCurrent();
    if (present) {
      return original;
    }
    const previous = snapshots.get(original);
    let catalog = previous?.scope === scope ? previous.catalog : undefined;
    if (!catalog?.models.has(model) || catalog.expires <= Date.now()) {
      outcome = "config";
      const config = await original.request(
        "config/read",
        { includeLayers: false },
        { signal: options.abandonSignal, timeoutMs: 2000, assertCurrent },
      );
      if (
        ["model_catalog_json", "openai_base_url", "chatgpt_base_url", "model_provider"].some(
          (key) => config.origins[key],
        )
      ) {
        outcome = "configured";
        return original;
      }
      assertCurrent();
      outcome = "refresh";
      const { fetchLiveProviderModelRows, LiveModelCatalogHttpError } = await (discoveryRuntime ??=
        import("openclaw/plugin-sdk/provider-catalog-live-runtime"));
      try {
        const next = await getCachedLiveCatalogValue({
          keyParts: ["codex-execution-catalog", scope, original.getInstanceId(), model],
          signal: options.abandonSignal,
          shouldCache: () => false,
          load: async (signal) => {
            const rows = await fetchLiveProviderModelRows({
              providerId: "openai",
              discoveryApiKey: login.accessToken,
              signal,
              timeoutMs: 5000,
              endpoint:
                "https://chatgpt.com/backend-api/codex/models?client_version=" +
                encodeURIComponent(version),
              auditContext: "openai-model-discovery",
              buildRequestHeaders: () => ({
                Accept: "application/json",
                Authorization: "Bearer " + login.accessToken,
                "ChatGPT-Account-ID": login.chatgptAccountId,
              }),
              readRows: (body) => {
                const models = asOptionalRecord(body)?.models;
                if (!Array.isArray(models)) {
                  throw new Error("Invalid Codex catalog");
                }
                return models;
              },
            });
            const models = new Set(
              rows.flatMap((row) => {
                const slug = asOptionalRecord(row)?.slug;
                return typeof slug === "string" ? [slug] : [];
              }),
            );
            if (!models.has(model)) {
              return undefined;
            }
            const content = JSON.stringify({ models: rows });
            const digest = sha256Hex(content);
            if (catalog?.digest === digest) {
              return { ...catalog, expires: Date.now() + 300_000 };
            }
            const dir = await mkdtemp(join(tmpdir(), "codex-models-"));
            const file = join(dir, "models.json");
            const cleanup = () => {
              void rm(dir, { recursive: true, force: true }).catch(() =>
                embeddedAgentLog.warn("Codex catalog cleanup failed"),
              );
            };
            try {
              await writeFile(file, content, { mode: 0o600, flag: "wx" });
              if (original.getCloseError() || original.getModelCatalogRevision() !== revision) {
                throw new Error("Codex catalog owner changed during discovery");
              }
            } catch (error) {
              cleanup();
              throw error;
            }
            original.addCloseHandler(cleanup);
            return { digest, file, models, expires: Date.now() + 300_000 };
          },
        });
        assertCurrent();
        if (!next) {
          snapshots.delete(original);
          outcome = "unlisted";
          return original;
        }
        catalog = next;
      } catch (error) {
        status = error instanceof LiveModelCatalogHttpError ? error.status : undefined;
        if (status === 401 || status === 403) {
          snapshots.delete(original);
          throw error;
        }
        if (!catalog?.models.has(model)) {
          throw error;
        }
        outcome = "cached";
      }
    } else {
      outcome = "reuse";
    }
    assertCurrent();
    replacement = await acquire({
      ...options,
      startOptions: {
        ...start,
        args: normalizeCodexAppServerArgs(
          start.args,
          "model_catalog_json=" + JSON.stringify(catalog.file),
        ),
      },
    });
    if (
      replacement.getServerVersion() !== version ||
      !(await hasModel(replacement, model, options))
    ) {
      throw new Error("Catalog not applied");
    }
    assertCurrent();
    snapshots.set(original, { scope, catalog });
    release(original);
    return replacement;
  } catch {
    if (replacement) {
      release(replacement);
    }
    outcome += "-fallback";
    try {
      assertCurrent();
    } catch (error) {
      release(original);
      throw error;
    }
    return original;
  } finally {
    const level = outcome.endsWith("-fallback") || outcome === "unlisted" ? "warn" : "debug";
    embeddedAgentLog[level]("codex subscription model catalog", {
      outcome,
      status,
      version,
      durationMs: Math.round(performance.now() - started),
    });
  }
}
