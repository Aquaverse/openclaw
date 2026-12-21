// Stage 1 wiring: Task store, tools, prompt hook, RPC and event bridge, all behind `worksEnabled`.
// Stage 2 wiring (behind `decisionsEnabled`, which needs `worksEnabled`): action/decision tools, the decision hook,
// run-trigger ledger, outbox delivery, decision RPC and startup reconciliation.
import path from "node:path";
import { getPluginRuntimeGatewayRequestScope } from "openclaw/plugin-sdk/plugin-runtime";
import type { OpenClawPluginApi } from "../api.js";
import { createClaimRpcHandlers } from "./claim-rpc.js";
import { createDecisionRpcHandlers } from "./decision-rpc.js";
import { createDecisionRuntime, DEFAULT_APPROVAL_TIMEOUT_MS } from "./decision-runtime.js";
import { createEventBridge } from "./events.js";
import { createEvidenceListRpcHandlers, createEvidenceRpcHandlers } from "./evidence-rpc.js";
import { createRuntimeBlobStores, guardBlobStores } from "./evidence/blob-store.js";
import {
  createEvidenceService,
  DEFAULT_EVIDENCE_CONFIG,
  type EvidenceService,
} from "./evidence/evidence-service.js";
import { registerGoalModule } from "./goal-module.js";
import { goalTurnContext } from "./goal/goal-hook.js";
import { createPreferenceRpcHandlers } from "./preference-rpc.js";
import { resolvePrincipal } from "./principal.js";
import { resolveProcessBootId } from "./process-boot.js";
import {
  NEXUS_ACTION_PROTOCOL,
  NEXUS_CLAIM_PROTOCOL,
  NEXUS_EVIDENCE_PROTOCOL,
  NEXUS_PREFERENCE_PROTOCOL,
  NEXUS_WATCH_PROTOCOL,
  NEXUS_TASK_PROTOCOL,
  renderOpenTasks,
} from "./prompt.js";
import {
  createFakeProvider,
  PROVIDER_MODES,
  type FakeProvider,
  type ProviderMode,
} from "./provider/fake-provider.js";
import { createPurgeReceiptsRpcHandlers, createPurgeRpcHandlers } from "./purge-rpc.js";
import { createPurgeService, type PurgeService } from "./purge/purge-service.js";
import { createTaskRpcHandlers } from "./rpc.js";
import { registerScheduleModule } from "./schedule-module.js";
import {
  createStoreHost,
  resolveNexusDatabasePath,
  resolveStoreWorkerUrl,
  type StoreHost,
} from "./store/host.js";
import { registerTaskStoreService } from "./task-module-service.js";
import { createTokenLedger } from "./tokens.js";
import { ACTION_TOOL_NAMES, createActionTools } from "./tools/action-tools.js";
import { CLAIM_TOOL_NAMES, createClaimTools } from "./tools/claim-tools.js";
import { createFileTools } from "./tools/file-tools.js";
import { createPreferenceTools, PREFERENCE_TOOL_NAMES } from "./tools/preference-tools.js";
import { createTaskTools, TASK_TOOL_NAMES } from "./tools/task-tools.js";
import { createWatchTools, WATCH_TOOL_NAMES } from "./tools/watch-tools.js";
import { createNexusUiHttpHandler, NEXUS_UI_BASE_PATH } from "./ui-http.js";
import { resolveVaultConfig } from "./vault-config.js";
import { createVaultRpcHandlers, VAULT_OPERATOR_ACTOR } from "./vault-rpc.js";
import { createChatIntake, createReplyIntake } from "./vault/vault-chat.js";
import { createFsVaultFileStore } from "./vault/vault-file-store.js";
import { NEXUS_VAULT_ATTACH_PROTOCOL, NEXUS_VAULT_PROTOCOL } from "./vault/vault-prompt.js";
import { buildFileRefContext } from "./vault/vault-refs.js";
import { createVaultService, type VaultService } from "./vault/vault-service.js";
import {
  createVaultUploadHandler,
  VAULT_UPLOAD_BASE_PATH,
  type VaultUploadHandler,
} from "./vault/vault-upload.js";
import { createWatchRpcHandlers } from "./watch-rpc.js";
import {
  createWatchRuntime,
  getSharedWatchState,
  resolveWatcherExtraTools,
  type WatchRuntime,
} from "./watch-runtime.js";
import { registerWorkModule, workProtocols } from "./work-module.js";

export type TaskModuleConfig = {
  ownerId?: string;
  decisionsEnabled?: boolean;
  /** Stage 3: Claim / Evidence ledger (needs decisionsEnabled: outbox delivery lives in the decision runtime). */
  claimsEnabled?: boolean;
  /** Stage 3 slice 2: evidence bytes (operator upload RPC + `blob` refs). Needs claimsEnabled; uses openBlobStore. */
  evidenceBlobsEnabled?: boolean;
  /** Stage 4: the Preference Store (tools nexus_preference_*, RPC nexus.preference.*). Confirming a value needs decisionsEnabled. */
  preferencesEnabled?: boolean;
  /** Stage 4: the Watcher (tools nexus_watch_*, RPC nexus.watch.*, background re-check turns). Needs claimsEnabled. */
  watchersEnabled?: boolean;
  /** Extra tools a re-check turn may use; only web_fetch / web_search are accepted (WATCHER_EXTRA_TOOL_ALLOWLIST). */
  watcherExtraTools?: string[];
  /** Stage 5: the personal file vault (tools nexus_file_*, RPC nexus.vault.*). Needs worksEnabled; attaching a file to a claim also needs evidence bytes. */
  vaultEnabled?: boolean;
  vaultOwnerQuotaBytes?: number;
  vaultMaxFileBytes?: number;
  /** Days an unreviewed inbox file waits before it is discarded; 0 (default) keeps it until the user removes it. */
  vaultInboxRetentionDays?: number;
  vaultTrashRetentionDays?: number;
  /** Folders nexus.vault.importPath may read from (default: Downloads and Documents). */
  vaultImportRoots?: string[];
  /**
   * Where the host stages media that travels with a chat message. Files are copied into the library
   * from below this directory only; default `<state>/media`. Point this elsewhere when the host keeps media on another
   * path, otherwise chat intake refuses every file with `outside_roots`.
   */
  vaultChatMediaRoot?: string;
  vaultMinFreeBytes?: number;
  vaultReservationRetentionDays?: number;
  vaultTombstoneRetentionDays?: number;
  vaultPurgeReceiptHashRetentionDays?: number;
  /** F2: extract searchable text from text-class files and let the console and the Agent search by content (default true under vaultEnabled). */
  vaultExtractEnabled?: boolean;
  /** F3: gateway-authenticated resumable chunked upload under /plugins/nexus-agent-core/vault-upload (default true under vaultEnabled). */
  vaultHttpUploadEnabled?: boolean;
  /** Files larger than this are not extracted (default 5 MiB). */
  vaultExtractMaxBytes?: number;
  /** Characters indexed per file (default 2 000 000). */
  vaultExtractMaxChars?: number;
  /** Stage 6: Goals (tools nexus_goal_*, RPC nexus.goal.*, the console "Goals" page). Needs worksEnabled. */
  goalsEnabled?: boolean;
  /** Slice W1: the Task and Work layers share this one switch (every Task gets a Work; tools nexus_work_*, RPC nexus.work.*). Slice W2 Commitments (tools nexus_commitment_*, RPC nexus.commitment.*) follow it too: no switch of their own. */
  worksEnabled?: boolean;
  /** Active goals one owner may hold (default 20). */
  goalMaxActivePerOwner?: number;
  evidenceTaskQuotaBytes?: number;
  evidenceOwnerQuotaBytes?: number;
  evidenceMaxUploadBytes?: number;
  evidenceWriterLeaseMs?: number;
  evidenceReservationTtlMs?: number;
  /** Enables the `incarnation_gone` absence-proof reason and the supersede-on-start step (DESIGN 9.5.1 checklist). */
  evidenceIncarnationGoneEnabled?: boolean;
  /** Fake provider: does it honour the idempotency key? (default true) */
  fakeProviderIdempotent?: boolean;
  /** Fake provider failure injection (default "ok"). */
  fakeProviderMode?: string;
  /** Attach an optional core approval card to nexus_decision_request (default true). */
  coreApprovalEnabled?: boolean;
  approvalTimeoutMs?: number;
};

const OPEN_TASKS_IN_PROMPT = 8;
// Module-level on purpose: reload and replacement re-run register() in the same module, and the store
// connection, the token ledger and the event bridge must outlive one registration generation.
const hosts = new Map<string, StoreHost>();
/**
 * `register()` runs once per registration mode in the same process (full, then discovery), and the tool factories of
 * either one can serve an Agent turn. Only the full registration starts the service and records its incarnation row,
 * so a writer started from the other one would name a row that does not exist (FOREIGN KEY on
 * blob_objects.writer_incarnation). Every registration therefore reads the row that was actually recorded.
 */
const processIncarnation: { id?: string } = {};
const ledger = createTokenLedger();
const events = createEventBridge();
let providerState: { key: string; provider: FakeProvider } | undefined;

/** One provider per (idempotent, mode, ledger): a reload with the same config keeps the same effect ledger. */
function sharedProvider(config: TaskModuleConfig, ledgerPath: string): FakeProvider {
  const mode: ProviderMode = (PROVIDER_MODES as readonly string[]).includes(
    config.fakeProviderMode ?? "ok",
  )
    ? ((config.fakeProviderMode ?? "ok") as ProviderMode)
    : "ok";
  const idempotent = config.fakeProviderIdempotent !== false;
  const key = `${ledgerPath}|${idempotent}|${mode}`;
  if (providerState?.key !== key) {
    providerState = { key, provider: createFakeProvider({ idempotent, mode, ledgerPath }) };
  }
  return providerState.provider;
}

function sharedHost(databasePath: string, workerUrl: URL): StoreHost {
  let host = hosts.get(databasePath);
  if (!host) {
    host = createStoreHost({ databasePath, workerUrl });
    hosts.set(databasePath, host);
  }
  return host;
}

/** Wiring that only tests and spikes supply; the normal registration passes nothing. */
export type TaskModuleSeams = {
  /** Awaited between the evidence byte write (A2) and phase B (crash probes). */
  evidenceAfterA2?: () => Promise<void>;
};

export function registerTaskModule(
  api: OpenClawPluginApi,
  config: TaskModuleConfig,
  seams: TaskModuleSeams = {},
) {
  const workerUrl = resolveStoreWorkerUrl(api.runtimeSource);
  if (!workerUrl) {
    api.logger.error(
      "nexus-agent-core: worksEnabled but runtimeSource is unknown; Task store not registered",
    );
    return;
  }
  const host = sharedHost(resolveNexusDatabasePath(), workerUrl);
  const getStore = async () => host.store;
  const claimsEnabled = config.decisionsEnabled === true && config.claimsEnabled === true;
  const vaultEnabled = config.vaultEnabled === true;
  if (config.claimsEnabled === true && !claimsEnabled) {
    api.logger.warn(
      "nexus-agent-core: claimsEnabled needs decisionsEnabled; the claim ledger stays off",
    );
  }
  const principalFor = (
    ctx: {
      agentId?: string;
      accountId?: string;
      senderId?: string;
      requesterSenderId?: string;
    } = {},
  ) => resolvePrincipal(config.ownerId, ctx);

  api.registerTool(
    (ctx) =>
      createTaskTools(
        {
          getStore,
          ledger,
          events,
          resolvePrincipal: principalFor,
          logger: api.logger,
          completionEnabled: claimsEnabled,
          worksEnabled: config.worksEnabled === true,
        },
        ctx,
      ),
    {
      names: [...TASK_TOOL_NAMES],
      optional: true,
    },
  );

  // ---- Stage 2: decisions, grants, executions (DESIGN section 8) ----
  const provider =
    config.decisionsEnabled === true
      ? sharedProvider(
          config,
          path.join(path.dirname(resolveNexusDatabasePath()), "fake-provider.jsonl"),
        )
      : undefined;
  // One boot id per process: the runtime stamps it into attempt ids and the service records the incarnation with it.
  const bootId = resolveProcessBootId();
  const ownIncarnationId = `inc-${bootId ?? "unavailable"}-${Math.random().toString(36).slice(2, 8)}`;
  const incarnationId = (): string => processIncarnation.id ?? ownIncarnationId;
  const evidenceEnabled = claimsEnabled && config.evidenceBlobsEnabled === true;
  if (config.evidenceBlobsEnabled === true && !claimsEnabled) {
    api.logger.warn(
      "nexus-agent-core: evidenceBlobsEnabled needs claimsEnabled; evidence bytes stay off",
    );
  }
  let evidence: EvidenceService | undefined;
  let purge: PurgeService | undefined;
  // Set once the host refuses the blob store (a non-bundled, non-official install). Evidence bytes are then off for
  // the rest of the process; every other Nexus feature is unaffected.
  let evidenceBytesUnavailable: string | undefined;
  let evidenceBlobs: ReturnType<typeof guardBlobStores> | undefined;
  const runtime = provider
    ? createDecisionRuntime({
        getStore,
        events,
        resolvePrincipal: principalFor,
        provider,
        enqueueInjection: (injection) => api.enqueueNextTurnInjection(injection),
        logger: api.logger,
        config: {
          coreApprovalEnabled: config.coreApprovalEnabled !== false,
          approvalTimeoutMs: config.approvalTimeoutMs ?? DEFAULT_APPROVAL_TIMEOUT_MS,
          claimsEnabled,
        },
        bootId,
      })
    : undefined;
  if (runtime && provider) {
    api.registerTool(
      (ctx) =>
        createActionTools(
          {
            getStore,
            events,
            resolvePrincipal: principalFor,
            provider,
            onOutboxWritten: () => runtime.kickOutbox(),
            claimsEnabled,
          },
          ctx,
        ),
      { names: [...ACTION_TOOL_NAMES], optional: true },
    );
    if (claimsEnabled) {
      if (evidenceEnabled) {
        const defaults = DEFAULT_EVIDENCE_CONFIG;
        evidenceBlobs = guardBlobStores(
          createRuntimeBlobStores((options) =>
            api.runtime.state.openBlobStore<{ owner: string }>(options),
          ),
          {
            onUnavailable: (reason) => {
              evidenceBytesUnavailable = reason;
              api.logger.warn(
                `nexus-agent-core: evidence bytes are off for this install (${reason}). The host gives the blob store only to bundled or officially listed plugins, and this plugin was installed from another source. Uploading, reading and attaching evidence files is unavailable; tasks, claims, decisions, preferences, watchers and metadata-only evidence keep working. Set evidenceBlobsEnabled=false to silence this message.`,
              );
            },
          },
        );
        evidence = createEvidenceService({
          getStore,
          blobs: evidenceBlobs,
          incarnationId,
          ...(seams.evidenceAfterA2 ? { afterA2: seams.evidenceAfterA2 } : {}),
          config: {
            limits: {
              taskQuotaBytes: config.evidenceTaskQuotaBytes ?? defaults.limits.taskQuotaBytes,
              ownerQuotaBytes: config.evidenceOwnerQuotaBytes ?? defaults.limits.ownerQuotaBytes,
              maxEntryBytes: config.evidenceMaxUploadBytes ?? defaults.limits.maxEntryBytes,
            },
            leases: {
              writerLeaseMs: config.evidenceWriterLeaseMs ?? defaults.leases.writerLeaseMs,
              reservationTtlMs: config.evidenceReservationTtlMs ?? defaults.leases.reservationTtlMs,
              reclaimLeaseMs: defaults.leases.reclaimLeaseMs,
            },
            incarnationGoneEnabled: config.evidenceIncarnationGoneEnabled === true,
          },
          onOutboxWritten: () => runtime.kickOutbox(),
          onEvidenceRegistered: (payload) => events.evidenceChanged(payload),
          logger: api.logger,
        });
        purge = createPurgeService({
          getStore,
          evidence,
          leases: evidence.config.leases,
          incarnationGoneEnabled: config.evidenceIncarnationGoneEnabled === true,
          onPurged: (payload) => events.taskPurged(payload),
          logger: api.logger,
        });
      }
      api.registerTool(
        (ctx) =>
          createClaimTools(
            {
              getStore,
              resolvePrincipal: principalFor,
              onOutboxWritten: () => runtime.kickOutbox(),
              ...(evidence ? { evidence } : {}),
            },
            ctx,
          ),
        { names: [...CLAIM_TOOL_NAMES], optional: true },
      );
      if (evidence) {
        for (const [method, handler, scope] of createEvidenceRpcHandlers({
          getStore,
          evidence,
          events,
          resolvePrincipal: () => principalFor(),
          kickOutbox: () => runtime.kickOutbox(),
        })) {
          api.registerGatewayMethod(method, handler, { scope });
        }
      } else {
        // No evidence service (bytes off), but the Task page still lists the evidence rows: read-only.
        for (const [method, handler, scope] of createEvidenceListRpcHandlers({
          getStore,
          resolvePrincipal: () => principalFor(),
        })) {
          api.registerGatewayMethod(method, handler, { scope });
        }
      }
      if (purge) {
        for (const [method, handler, scope] of createPurgeRpcHandlers({
          getStore,
          purge,
          events,
          resolvePrincipal: () => principalFor(),
        })) {
          api.registerGatewayMethod(method, handler, { scope });
        }
      } else {
        // No purge service (evidence bytes off), but the console's receipts tab still lists receipts: read-only.
        for (const [method, handler, scope] of createPurgeReceiptsRpcHandlers({
          getStore,
          resolvePrincipal: () => principalFor(),
        })) {
          api.registerGatewayMethod(method, handler, { scope });
        }
      }
      for (const [method, handler, scope] of createClaimRpcHandlers({
        getStore,
        events,
        resolvePrincipal: () => principalFor(),
        kickOutbox: () => runtime.kickOutbox(),
      })) {
        api.registerGatewayMethod(method, handler, { scope });
      }
    }
    // Authority is never decided here: this hook only creates the (side-effect free) decision entry and, on a user
    // turn, offers an optional core approval card for nexus_decision_request. Grants are consumed in the tool handler.
    api.on("before_tool_call", async (event, ctx) => runtime.beforeToolCall(event, ctx));
    for (const [method, handler, scope] of createDecisionRpcHandlers({
      getStore,
      events,
      runtime,
      resolvePrincipal: () => principalFor(),
      providerCaps: () => provider.caps(),
    })) {
      api.registerGatewayMethod(method, handler, { scope });
    }
  } else if (config.decisionsEnabled === true) {
    api.logger.error("nexus-agent-core: decisionsEnabled but the provider could not be created");
  }

  // ---- Stage 4: the Watcher (DESIGN section 10). Needs the claim ledger: a watch is about one claim. ----
  let watchRuntime: WatchRuntime | undefined;
  if (config.watchersEnabled === true && !(claimsEnabled && runtime)) {
    api.logger.warn("nexus-agent-core: watchersEnabled needs claimsEnabled; the Watcher stays off");
  }
  if (config.watchersEnabled === true && claimsEnabled && runtime) {
    const decisionRuntime = runtime;
    const watcherExtraTools = resolveWatcherExtraTools(config.watcherExtraTools);
    if (watcherExtraTools.rejected.length > 0) {
      api.logger.warn(
        `nexus-agent-core: watcherExtraTools ignores ${watcherExtraTools.rejected.join(", ")}: a re-check turn reads untrusted content and may only be given web_fetch / web_search`,
      );
    }
    const watchers = createWatchRuntime({
      getStore,
      events,
      resolvePrincipal: principalFor,
      scheduler: {
        schedule: async (params) =>
          api.session.workflow.scheduleSessionTurn({
            sessionKey: params.sessionKey,
            delayMs: params.delayMs,
            message: params.message,
            deliveryMode: "none",
            name: params.name,
            tag: params.tag,
            deleteAfterRun: true,
          }),
        unscheduleByTag: async (params) => api.session.workflow.unscheduleSessionTurnsByTag(params),
      },
      recordTrigger: (ctx) => decisionRuntime.recordTrigger(ctx),
      onOutboxWritten: () => decisionRuntime.kickOutbox(),
      logger: api.logger,
      // The host registers this plugin more than once and routes different hooks to different registrations.
      state: getSharedWatchState(),
      ...(config.watcherExtraTools ? { extraTools: watcherExtraTools.tools } : {}),
    });
    watchRuntime = watchers;
    api.registerTool(
      (ctx) =>
        createWatchTools(
          {
            getStore,
            events,
            resolvePrincipal: principalFor,
            after: (principal, change) => watchers.afterChange(principal, change),
          },
          ctx,
        ),
      { names: [...WATCH_TOOL_NAMES], optional: true },
    );
    for (const [method, handler, scope] of createWatchRpcHandlers({
      getStore,
      events,
      resolvePrincipal: () => principalFor(),
      afterCancel: (principal, watch) =>
        watchers.afterChange(principal, { kind: "cancelled", watch }),
    })) {
      api.registerGatewayMethod(method, handler, { scope });
    }
    // The host's own statement of which cron job is running (the hook context has no jobId: spike 4, 2026-10-14).
    api.on("cron_changed", async (event) => watchers.onCronChanged(event));
    api.logger.info("nexus-agent-core: watcher hooks registered (cron_changed, before_tool_call)");
    // nexus_watch_report only counts inside a turn that was authenticated as a watcher.
    api.on("before_tool_call", async (event, ctx) => watchers.beforeToolCall(event, ctx));
  }

  // ---- Slice W4b: follow-up checks. The schedule layer follows worksEnabled (design 12.4); the dispatcher timer lives in the service. ----
  const scheduleModule = registerScheduleModule({
    api,
    getStore,
    events,
    principalFor,
    ...(config.watcherExtraTools ? { watcherExtraTools: config.watcherExtraTools } : {}),
    ...(runtime ? { recordTrigger: (ctx) => runtime.recordTrigger(ctx) } : {}),
  });

  // ---- Stage 5: the personal file vault (Vault design). Files stay on this computer, next to nexus.sqlite. ----
  let vault: VaultService | undefined;
  let vaultRoot: string | undefined;
  let replyOutputDirectory: string | undefined;
  let vaultUploads: VaultUploadHandler | undefined;
  if (vaultEnabled) {
    const stateDir = path.dirname(resolveNexusDatabasePath());
    const vaultConfig = resolveVaultConfig(config, stateDir);
    if (vaultConfig.chatMediaRoot) {
      replyOutputDirectory = path.join(vaultConfig.chatMediaRoot, "outbound");
    }
    vaultRoot = path.join(stateDir, "vault");
    const files = createFsVaultFileStore(vaultRoot);
    const created = createVaultService({
      getStore,
      files,
      incarnationId,
      incarnationGoneEnabled: config.evidenceIncarnationGoneEnabled === true,
      config: () => vaultConfig,
      onChanged: (event) => events.vaultChanged(event),
      logger: api.logger,
    });
    vault = created;
    if (config.vaultHttpUploadEnabled !== false) {
      vaultUploads = createVaultUploadHandler({
        dir: path.join(stateDir, "vault", "uploads"),
        ingest: (who, input) => created.ingest(who, input),
        freeBytes: () => files.freeBytes(),
        resolvePrincipal: () => principalFor(),
        readScopes: () => getPluginRuntimeGatewayRequestScope()?.client?.connect?.scopes ?? [],
        maxFileBytes: () => vaultConfig.limits.maxFileBytes,
        minFreeBytes: () => vaultConfig.minFreeBytes,
      });
      const uploadHandler = vaultUploads.handler;
      api.registerHttpRoute({
        path: VAULT_UPLOAD_BASE_PATH,
        match: "prefix",
        auth: "gateway",
        handler: async (req, res) => {
          await uploadHandler(req, res);
          return true;
        },
      });
    }
    api.registerTool(
      (ctx) =>
        createFileTools(
          {
            getStore,
            vault: created,
            resolvePrincipal: principalFor,
            logger: api.logger,
            ...(evidence ? { evidence } : {}),
          },
          ctx,
        ),
      {
        names: [
          "nexus_file_search",
          "nexus_file_get",
          ...(evidence ? (["nexus_file_attach"] as const) : []),
        ],
        optional: true,
      },
    );
    for (const [method, handler, scope] of createVaultRpcHandlers({
      getStore,
      service: created,
      events,
      resolvePrincipal: () => principalFor(),
      maxFileBytes: () => vaultConfig.limits.maxFileBytes,
    })) {
      api.registerGatewayMethod(method, handler, { scope });
    }
    // Chat attachments: the message hook is the only point where the conversation and the staged file are both known.
    // The handler is void and fire-and-forget, so a slow or failing intake never delays a reply.
    const intakeDeps = {
      vault: created,
      resolvePrincipal: () => principalFor(),
      importedBy: VAULT_OPERATOR_ACTOR,
      ...(api.logger ? { logger: api.logger } : {}),
    };
    const intake = createChatIntake(intakeDeps);
    api.on("message_received", (event) => intake(event));
    // The other direction, same filing: files the agent sends with its answer are kept beside the ones the user sent.
    const replies = createReplyIntake(intakeDeps);
    api.on("reply_payload_sending", (event) => replies(event));
  }

  // ---- Stage 6: Goals (Goals design; goal-module.ts). A goal is context for the Agent, never authority. ----
  const goals = registerGoalModule({ api, config, getStore, events, principalFor });

  // ---- Slice W1/W2: the Work layer and, on top of it, Commitments (work-module.ts, commitment-module.ts). ----
  registerWorkModule({ api, config, getStore, events, principalFor });

  // Stage 1 only handles user turns. The watcher branch for cron/heartbeat turns comes in front of this
  // check in Stage 4 (DESIGN section 7.1); Stage 2 adds `requiresToolAuthority` for per-session lockdown.
  api.on("before_prompt_build", async (event, ctx) => {
    // The watcher branch goes in front of the user-trigger check (section 7.1): a background re-check is a cron turn. A turn
    // that carries our marker is either authenticated here or stripped of every tool; anything else falls through.
    if (ctx.trigger === "cron" && watchRuntime) {
      const watcherTurn = await watchRuntime.authenticate(event, ctx);
      if (watcherTurn) {
        return watcherTurn;
      }
    }
    // The follow-up check branch (W4b) is the same idea with its own marker: ours, or no tools at all.
    if (ctx.trigger === "cron") {
      const checkTurn = await scheduleModule.authenticate(event, ctx);
      if (checkTurn) {
        return checkTurn;
      }
    }
    // Every trigger is recorded (cron and heartbeat too): the tool phase reads it back and fails closed (section 8.8.1).
    await runtime?.recordTrigger(ctx);
    if (ctx.trigger !== "user") {
      return undefined;
    }
    const principal = principalFor(ctx);
    if (!principal) {
      return undefined;
    }
    try {
      const open = await host.store.listOpen({ principal, limit: OPEN_TASKS_IN_PROMPT });
      const protocols = runtime
        ? [
            NEXUS_TASK_PROTOCOL,
            NEXUS_ACTION_PROTOCOL,
            ...(claimsEnabled ? [NEXUS_CLAIM_PROTOCOL] : []),
            ...(evidenceEnabled ? [NEXUS_EVIDENCE_PROTOCOL] : []),
            ...(config.preferencesEnabled === true ? [NEXUS_PREFERENCE_PROTOCOL] : []),
            ...(watchRuntime ? [NEXUS_WATCH_PROTOCOL] : []),
          ]
        : [NEXUS_TASK_PROTOCOL];
      protocols.push(...workProtocols(config));
      if (vault) {
        protocols.push(
          evidence
            ? `${NEXUS_VAULT_PROTOCOL}\n${NEXUS_VAULT_ATTACH_PROTOCOL}`
            : NEXUS_VAULT_PROTOCOL,
        );
        if (replyOutputDirectory) {
          protocols.push(
            `When delivering a file you generated, place a copy of the finished file in a new unique subdirectory of ${JSON.stringify(replyOutputDirectory)}, keeping its filename. If the user specified a destination, also save the original there. Attach the staged copy in the final reply, or link its absolute path in Markdown, so it can be filed in the personal vault. Only stage files you actually generated for this request.`,
          );
        }
      }
      // F3: a `#VF…` reference code in the user's message names a vault file; the Agent learns which file (metadata only).
      let fileRefs: string | undefined;
      if (vault) {
        try {
          fileRefs = await buildFileRefContext(
            await getStore(),
            principal,
            (event as { prompt?: unknown }).prompt,
          );
        } catch (error) {
          api.logger.warn(
            `nexus-agent-core: could not resolve file references: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
      const goalTurn = goals
        ? await goalTurnContext(
            goals,
            principal,
            (ctx as { sessionKey?: string }).sessionKey,
            event,
            api.logger,
          )
        : undefined;
      if (goalTurn) {
        protocols.push(...goalTurn.protocols);
      }
      const context = [
        open.length > 0 ? renderOpenTasks(open) : undefined,
        fileRefs,
        ...(goalTurn?.context ?? []),
      ].filter((part): part is string => part !== undefined);
      return {
        prependSystemContext: protocols.join("\n\n"),
        ...(context.length > 0 ? { prependContext: context.join("\n\n") } : {}),
      };
    } catch (error) {
      api.logger.warn(
        `nexus-agent-core: could not read open Tasks, skipping injection: ${error instanceof Error ? error.message : String(error)}`,
      );
      return undefined;
    }
  });

  for (const [method, handler, scope] of createTaskRpcHandlers({
    getStore,
    events,
    resolvePrincipal: () => principalFor(),
  })) {
    api.registerGatewayMethod(method, handler, { scope });
  }

  // ---- Stage 4: read-only server-rendered pages behind gateway auth. ----
  api.registerHttpRoute({
    path: NEXUS_UI_BASE_PATH,
    match: "prefix",
    auth: "gateway",
    handler: createNexusUiHttpHandler({
      getStore,
      resolvePrincipal: () => principalFor(),
      readScopes: () => getPluginRuntimeGatewayRequestScope()?.client?.connect?.scopes ?? [],
      claimsEnabled,
      preferencesEnabled: config.preferencesEnabled === true,
      watchersEnabled: watchRuntime !== undefined,
    }),
  });
  // ---- Stage 4: Preference Store (DESIGN section 11). A preference is a default, never authority. ----
  if (config.preferencesEnabled === true) {
    api.registerTool(
      (ctx) =>
        createPreferenceTools(
          {
            getStore,
            events,
            resolvePrincipal: principalFor,
            decisionsEnabled: runtime !== undefined,
            onOutboxWritten: () => runtime?.kickOutbox(),
          },
          ctx,
        ),
      { names: [...PREFERENCE_TOOL_NAMES], optional: true },
    );
    for (const [method, handler, scope] of createPreferenceRpcHandlers({
      getStore,
      events,
      resolvePrincipal: () => principalFor(),
    })) {
      api.registerGatewayMethod(method, handler, { scope });
    }
  }

  registerTaskStoreService({
    api,
    host,
    events,
    principalFor,
    scheduleModule,
    goals,
    ...(vault ? { vault } : {}),
    ...(vaultRoot ? { vaultRoot } : {}),
    ...(vaultUploads ? { vaultUploads } : {}),
    ...(runtime ? { runtime } : {}),
    ...(watchRuntime ? { watchRuntime } : {}),
    ...(evidence ? { evidence } : {}),
    ...(evidenceBlobs ? { evidenceBlobs } : {}),
    evidenceBytesUnavailable: () => evidenceBytesUnavailable,
    ...(purge ? { purge } : {}),
    bootId,
    ownIncarnationId,
    processIncarnation,
    claimsEnabled,
    vaultEnabled,
    evidenceIncarnationGoneEnabled: config.evidenceIncarnationGoneEnabled === true,
  });
  const principal = principalFor();
  if (vault && principal) {
    return {
      service: vault,
      principal,
      async getFile(fileId: string) {
        const got = await host.store.vaultGet({ principal, fileId });
        return got.outcome === "ok" ? got.file : undefined;
      },
    };
  }
  return undefined;
}
