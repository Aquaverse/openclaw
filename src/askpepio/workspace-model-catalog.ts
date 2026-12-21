import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { isRecord } from "@openclaw/normalization-core/record-coerce";
import { resolveDefaultModelMaxTokens } from "../agents/defaults.js";
import { readConfigFileSnapshot } from "../config/io.js";
import { mutateConfigFile } from "../config/mutate.js";
import type { ModelDefinitionConfig } from "../config/types.models.js";
import { accountModelPicker } from "./model-window.mjs";

function positive(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

type ModelSession = {
  accounts: string;
  owner: { id: string; service?: string; modelsProof?: string };
  grant?: { browser_refresh_token: string };
};

export async function listModels({ accounts, owner, grant }: ModelSession) {
  const url = new URL("/v1/gateway/models", accounts);
  if (url.protocol !== "https:") {
    throw new Error("Invalid account service");
  }
  let proof = owner.modelsProof;
  if (grant) {
    const digest = createHash("sha256")
      .update(Buffer.from([255]))
      .update("browser\0")
      .update(grant.browser_refresh_token)
      .digest();
    proof = createHash("sha256").update("askpepio-models-v1:").update(digest).digest("hex");
  } else if (!owner.service || new URL(owner.service).origin !== url.origin) {
    throw new Error("Account service mismatch");
  }
  if (!proof || !/^[a-f0-9]{64}$/.test(proof)) {
    throw new Error("Missing catalog authorization");
  }
  const response = await fetch(url, {
    method: "POST",
    headers: { Authorization: "Models " + owner.id + ":" + proof },
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) {
    throw new Error("Account model discovery failed");
  }
  const body: unknown = await response.json();
  if (
    !isRecord(body) ||
    body.ap_user_id !== owner.id ||
    !Array.isArray(body.models) ||
    !body.models.length
  ) {
    throw new Error("Empty account catalog");
  }
  const rows = new Map<string, { contextWindow?: number; maxTokens?: number }>();
  for (const id of body.models) {
    if (typeof id !== "string" || !id || id.trim() !== id) {
      throw new Error("Invalid account model ID");
    }
    const limits = isRecord(body.model_configurations) ? body.model_configurations[id] : undefined;
    rows.set(id, {
      contextWindow: isRecord(limits) ? positive(limits.max_input_tokens) : undefined,
      maxTokens: isRecord(limits) ? positive(limits.max_output_tokens) : undefined,
    });
  }
  return rows;
}

export async function refreshWorkspaceModels(
  target: string,
  current: () => boolean,
  session: ModelSession,
) {
  if (!current()) {
    return;
  }
  const endpoint = target.trim().replace(/\/+$/, "");
  const snapshot = await readConfigFileSnapshot();
  if (!snapshot.valid || !snapshot.hash || !current()) {
    return;
  }
  const cfg = snapshot.sourceConfig;
  // Update only the provider managed by account login.
  const matches = Object.entries(cfg.models?.providers ?? {}).filter(
    ([id, provider]) =>
      provider.baseUrl.replace(/\/+$/, "") === endpoint &&
      provider.apiKey === id + ":manual" &&
      cfg.auth?.profiles?.[id + ":manual"]?.provider === id,
  );
  const match = matches[0];
  if (!match || matches.length !== 1) {
    return;
  }
  const [id, provider] = match;
  const rows = await listModels(session);
  if (!current()) {
    return;
  }
  const existing = new Map(provider.models.map((row) => [row.id, row]));
  const ids = [...rows.keys()];
  const models = Array.from(rows, ([modelId, limits]): ModelDefinitionConfig => {
    const old = existing.get(modelId);
    if (old?.baseUrl && old.baseUrl.replace(/\/+$/, "") !== endpoint) {
      return old;
    }
    const model = old ?? {
      id: modelId,
      name: modelId,
      reasoning: false,
      input: ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      maxTokens: limits.maxTokens ?? resolveDefaultModelMaxTokens(limits.contextWindow),
    };
    return {
      ...model,
      ...(limits.contextWindow ? { contextWindow: limits.contextWindow } : {}),
      params: { ...model.params, supportsPiiReplace: true },
    };
  });
  const defaults = cfg.agents?.defaults;
  const picker = accountModelPicker(id, ids, defaults?.models ?? {});
  const selected = typeof defaults?.model === "string" ? defaults.model : defaults?.model?.primary;
  const prefix = id + "/";
  const replaceDefault = selected?.startsWith(prefix) && !rows.has(selected.slice(prefix.length));
  if (
    !replaceDefault &&
    isDeepStrictEqual(models, provider.models) &&
    isDeepStrictEqual(picker, defaults?.models)
  ) {
    return;
  }
  const assertCurrent = () => {
    if (!current()) {
      throw new Error("Workspace login changed");
    }
  };
  await mutateConfigFile({
    baseHash: snapshot.hash,
    afterWrite: { mode: "auto" },
    writeOptions: { beforeCommit: assertCurrent },
    mutate(draft) {
      assertCurrent();
      const managed = draft.models?.providers?.[id];
      if (!managed) {
        throw new Error("Workspace provider changed");
      }
      managed.models = models;
      draft.agents ??= {};
      const next = (draft.agents.defaults ??= {});
      next.models = picker;
      if (replaceDefault) {
        const primary = prefix + ids[0];
        next.model = typeof next.model === "string" ? primary : { ...next.model, primary };
      }
    },
  });
}
