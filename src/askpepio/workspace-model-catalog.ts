import { setImmediate as yieldToGateway } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { isRecord } from "@openclaw/normalization-core/record-coerce";
import { findPersistedAuthProfileCredentialAsync } from "../agents/auth-profiles.js";
import { resolveDefaultModelMaxTokens } from "../agents/defaults.js";
import { readConfigFileSnapshot } from "../config/io.js";
import { mutateConfigFile } from "../config/mutate.js";
import type { ModelDefinitionConfig } from "../config/types.models.js";
import type { ConfigFileSnapshot } from "../config/types.openclaw.js";
import { readResponseWithLimit } from "../infra/http-body.js";
import { fetchWithSsrFGuard } from "../infra/net/fetch-guard.js";
import {
  SsrFBlockedError,
  ssrfPolicyFromHttpBaseUrlFakeIpHostnameAllowlist,
} from "../infra/net/ssrf.js";
import { accountModelPicker, modelContextWindow } from "./model-window.mjs";

class ModelDiscoveryError extends Error {
  constructor(
    readonly reason:
      | "http"
      | "invalid-endpoint"
      | "invalid-response"
      | "invalid-model"
      | "missing-credential",
    readonly status?: number,
  ) {
    super("Model discovery failed");
  }
}

function positive(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

async function fetchRows(url: URL, key: string, loopback: boolean, signal?: AbortSignal) {
  const { response, release } = await fetchWithSsrFGuard({
    url: url.href,
    // Custom workspace endpoints must keep the default DNS restrictions.
    policy: loopback
      ? { allowedHostnames: [url.hostname] }
      : url.href === "https://snapshot-alpha.sending.me/v1/models" ||
          url.href === "https://snapshot-alpha.sending.me/model_group/info"
        ? ssrfPolicyFromHttpBaseUrlFakeIpHostnameAllowlist(url.href)
        : undefined,
    requireHttps: !loopback,
    maxRedirects: 0,
    timeoutMs: 15000,
    capture: false,
    signal,
    init: { method: "GET", headers: { Authorization: "Bearer " + key }, cache: "no-store" },
  });
  let body: unknown;
  try {
    if (!response.ok) {
      throw new ModelDiscoveryError("http", response.status);
    }
    body = JSON.parse((await readResponseWithLimit(response, 4 * 1024 * 1024)).toString("utf8"));
  } finally {
    await release();
  }
  if (!isRecord(body) || !Array.isArray(body.data)) {
    throw new ModelDiscoveryError("invalid-response");
  }
  return body.data as unknown[];
}

type ModelLimits = { contextWindow?: number; maxTokens?: number; vision?: boolean };

function modelVision(row: Record<string, unknown>, info?: Record<string, unknown>) {
  for (const flag of [row.supports_vision, info?.supports_vision]) {
    if (typeof flag === "boolean") {
      return flag;
    }
  }
  for (const inputs of [row.supported_modalities, info?.supported_modalities]) {
    if (
      Array.isArray(inputs) &&
      inputs.length > 0 &&
      inputs.every((value) => typeof value === "string" && value.trim().length > 0)
    ) {
      return inputs.includes("image");
    }
  }
  return undefined;
}

async function listModels(
  endpoint: string,
  key: string,
  current: () => boolean,
  signal?: AbortSignal,
  custom = false,
) {
  const url = new URL(endpoint);
  // Only an operator-configured local PII route may use the loopback exception.
  const loopback = custom && ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname);
  if (
    (url.protocol !== "https:" && !(loopback && url.protocol === "http:")) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new ModelDiscoveryError("invalid-endpoint");
  }
  const base = url.pathname.replace(/\/+$/, "").replace(/\/v1$/, "");
  url.pathname = base + "/v1/models";
  const rows = new Map<string, ModelLimits>();
  for (const row of await fetchRows(url, key, loopback, signal)) {
    if (!isRecord(row) || typeof row.id !== "string" || !row.id || /[\s*]/u.test(row.id)) {
      throw new ModelDiscoveryError("invalid-model");
    }
    if (rows.has(row.id)) {
      continue;
    }
    const info = isRecord(row.model_info) ? row.model_info : undefined;
    rows.set(row.id, {
      vision: modelVision(row, info),
      contextWindow: modelContextWindow(row),
      maxTokens: positive(row.max_output_tokens) ?? positive(info?.max_output_tokens),
    });
  }
  if (current() && [...rows.values()].some((row) => row.vision === undefined)) {
    // Group metadata may describe more models than the user's callable list.
    url.pathname = base + "/model_group/info";
    try {
      for (const group of await fetchRows(url, key, loopback, signal)) {
        if (
          isRecord(group) &&
          typeof group.model_group === "string" &&
          typeof group.supports_vision === "boolean"
        ) {
          const row = rows.get(group.model_group);
          if (row) {
            row.vision ??= group.supports_vision;
          }
        }
      }
    } catch {
      signal?.throwIfAborted();
      // Older gateways can still supply an authoritative model list.
    }
  }
  return rows;
}

function withVision(model: ModelDefinitionConfig, vision: boolean | undefined) {
  if (vision === undefined || Boolean(model.input?.includes("image")) === vision) {
    return model;
  }
  const input: ModelDefinitionConfig["input"] = (model.input ?? ["text"]).filter(
    (value) => value !== "image",
  );
  if (vision) {
    input.push("image");
  }
  return { ...model, input };
}

export async function refreshConfiguredVision(
  account: string | undefined,
  current: () => boolean,
  signal?: AbortSignal,
) {
  const snapshot = await readConfigFileSnapshot();
  if (!snapshot.valid || !snapshot.hash || !current()) {
    return false;
  }
  const config = snapshot.sourceConfig;
  const updates = new Map<string, ModelDefinitionConfig[]>();

  for (const [id, provider] of Object.entries(config.models?.providers ?? {})) {
    const endpoint = provider.baseUrl.replace(/\/+$/, "");
    const profileId = id + ":manual";
    if (
      endpoint === account ||
      provider.api !== "openai-completions" ||
      (provider.apiKey ?? profileId) !== profileId ||
      config.auth?.profiles?.[profileId]?.provider !== id ||
      !provider.models.some((row) => row.params?.supportsPiiReplace === true)
    ) {
      continue;
    }
    if (!current()) {
      return false;
    }
    try {
      const auth = await findPersistedAuthProfileCredentialAsync({ profileId });
      if (auth?.type !== "api_key" || auth.provider !== id || !auth.key?.trim() || !current()) {
        continue;
      }
      const rows = await listModels(endpoint, auth.key.trim(), current, signal, true);
      if (!rows.size) {
        continue;
      }
      // Keep the operator's provider, aliases, picker and default intact.
      const models = provider.models.map((model) =>
        model.params?.supportsPiiReplace === true &&
        (!model.baseUrl || model.baseUrl.replace(/\/+$/, "") === endpoint)
          ? withVision(model, rows.get(model.id)?.vision ?? false)
          : model,
      );
      if (!isDeepStrictEqual(models, provider.models)) {
        updates.set(id, models);
      }
    } catch {
      signal?.throwIfAborted();
      console.warn("[AskPepio] configured vision discovery unavailable");
    }
  }
  if (!current() || !updates.size) {
    return false;
  }
  await mutateConfigFile({
    baseHash: snapshot.hash,
    afterWrite: { mode: "auto" },
    writeOptions: {
      beforeCommit() {
        if (!current()) {
          throw new Error("Workspace changed");
        }
      },
    },
    mutate(draft) {
      for (const [id, models] of updates) {
        const provider = draft.models?.providers?.[id];
        if (provider) {
          provider.models = models;
        }
      }
    },
  });
  return true;
}

export async function refreshWorkspaceModels(
  target: string,
  current: () => boolean,
  options?: {
    snapshot?: ConfigFileSnapshot;
    signal?: AbortSignal;
    onListed?: (count: number) => void;
  },
) {
  if (!current()) {
    return false;
  }
  const endpoint = target.trim().replace(/\/+$/, "");
  const snapshot = options?.snapshot ?? (await readConfigFileSnapshot());
  if (!snapshot.valid || !snapshot.hash || !current()) {
    return false;
  }
  const cfg = snapshot.sourceConfig;
  // Update only the provider managed by account login.
  const matches = Object.entries(cfg.models?.providers ?? {}).filter(
    ([id, provider]) =>
      provider.baseUrl.replace(/\/+$/, "") === endpoint &&
      (provider.apiKey ?? id + ":manual") === id + ":manual" &&
      cfg.auth?.profiles?.[id + ":manual"]?.provider === id,
  );
  const match = matches[0];
  if (!match || matches.length !== 1) {
    return false;
  }
  const [id, provider] = match;
  const credential = await findPersistedAuthProfileCredentialAsync({ profileId: id + ":manual" });
  if (credential?.type !== "api_key" || credential.provider !== id || !credential.key?.trim()) {
    throw new ModelDiscoveryError("missing-credential");
  }
  if (!current()) {
    return false;
  }
  const rows = await listModels(endpoint, credential.key.trim(), current, options?.signal);
  if (!current()) {
    return false;
  }
  const existing = new Map(provider.models.map((row) => [row.id, row]));
  const ids = [...rows.keys()];
  options?.onListed?.(ids.length);
  const models = Array.from(rows, ([modelId, limits]): ModelDefinitionConfig => {
    const old = existing.get(modelId);
    if (old?.baseUrl && old.baseUrl.replace(/\/+$/, "") !== endpoint) {
      return old;
    }
    const model: ModelDefinitionConfig = old ?? {
      id: modelId,
      name: modelId,
      reasoning: false,
      input: ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      maxTokens: limits.maxTokens ?? resolveDefaultModelMaxTokens(limits.contextWindow),
    };
    return {
      ...withVision(model, limits.vision ?? false),
      ...(limits.contextWindow ? { contextWindow: limits.contextWindow } : {}),
      params: { ...model.params, supportsPiiReplace: true },
    };
  });
  const defaults = cfg.agents?.defaults;
  const picker = accountModelPicker(id, ids, defaults?.models ?? {});
  const selected = typeof defaults?.model === "string" ? defaults.model : defaults?.model?.primary;
  const prefix = id + "/";
  const replaceDefault = selected
    ? selected.startsWith(prefix) && !rows.has(selected.slice(prefix.length))
    : ids.length > 0;
  if (
    !replaceDefault &&
    (ids.length > 0 || provider.params?.askpepioAccount === true) &&
    isDeepStrictEqual(models, provider.models) &&
    isDeepStrictEqual(picker, defaults?.models)
  ) {
    return false;
  }
  const assertCurrent = () => {
    if (!current()) {
      throw new Error("Workspace login changed");
    }
  };
  // Let pending sockets and health probes run before committing a changed picker catalog.
  if (!options?.snapshot) {
    await yieldToGateway();
    assertCurrent();
  }
  const writeStart = Date.now();
  await mutateConfigFile({
    baseHash: snapshot.hash,
    afterWrite: options?.snapshot
      ? { mode: "none", reason: "Gateway startup loads the updated catalog" }
      : { mode: "auto" },
    writeOptions: { beforeCommit: assertCurrent },
    mutate(draft) {
      assertCurrent();
      const managed = draft.models?.providers?.[id];
      if (!managed) {
        throw new Error("Workspace provider changed");
      }
      managed.models = models;
      if (!ids.length) {
        // With no model rows, retain evidence that this is an account-owned list.
        managed.params = { ...managed.params, askpepioAccount: true };
      }
      draft.agents ??= {};
      const next = (draft.agents.defaults ??= {});
      next.models = picker;
      if (replaceDefault && !ids.length) {
        next.model = typeof next.model === "string" ? {} : { ...next.model };
        delete next.model.primary;
      } else if (replaceDefault) {
        const primary = prefix + ids[0];
        next.model = typeof next.model === "string" ? primary : { ...next.model, primary };
      }
    },
  });
  console.info(
    `[AskPepio] model catalog write durationMs=${Date.now() - writeStart} count=${ids.length} defaultReplaced=${replaceDefault}`,
  );
  return true;
}

// Return only a change signal. The scoped models.list reader owns client visibility.
export async function refreshPickerCatalog(
  target: string,
  current: () => boolean,
  options?: {
    signal?: AbortSignal;
    snapshot?: ConfigFileSnapshot;
    source: "startup";
    log: { warn: (message: string) => void };
  },
) {
  const start = Date.now();
  const source = options?.source ?? "picker";
  const warn = (message: string) => (options ? options.log.warn(message) : console.warn(message));
  let count: number | undefined;
  try {
    const changed = await refreshWorkspaceModels(target, current, {
      signal: options?.signal,
      snapshot: options?.snapshot,
      onListed: (total) => {
        count = total;
      },
    });
    if (!current() || count === undefined) {
      warn(
        `[AskPepio] ${source} discovery skipped reason=${!current() ? "workspace-changed" : "provider-unavailable"} durationMs=${Date.now() - start}`,
      );
      return null;
    }
    console.info(
      `[AskPepio] ${source} discovery count=${count} changed=${changed} durationMs=${Date.now() - start}`,
    );
    return { changed };
  } catch (error) {
    const status = error instanceof ModelDiscoveryError ? (error.status ?? "none") : "none";
    const reason =
      error instanceof ModelDiscoveryError
        ? error.reason
        : error instanceof SsrFBlockedError
          ? "blocked-destination"
          : error instanceof SyntaxError
            ? "invalid-response"
            : error instanceof Error && error.name === "TimeoutError"
              ? "timeout"
              : !current()
                ? "workspace-changed"
                : count !== undefined
                  ? "config-write"
                  : "request";
    warn(
      `[AskPepio] ${source} discovery failed status=${status} reason=${reason} count=${count ?? 0} durationMs=${Date.now() - start}`,
    );
    return null;
  }
}
