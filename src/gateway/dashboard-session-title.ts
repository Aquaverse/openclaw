import { AsyncLocalStorage } from "node:async_hooks";
import { truncateUtf16Safe } from "@openclaw/normalization-core/utf16-slice";
import type { AdmittedRunOperatorAuthority } from "../agents/admitted-run-context.js";
import { resolveAgentWorkspaceDir, resolveNativeModelPrimary } from "../agents/agent-scope.js";
import { splitTrailingAuthProfile } from "../agents/model-ref-profile.js";
import { resolveSessionModelRef } from "../agents/session-model-ref.js";
import { resolveSessionRuntimeOverrideForProvider } from "../agents/session-runtime-compat.js";
import { resolveUtilityModelRefForAgent } from "../agents/utility-model.js";
import { withWorktreeSourceWait } from "../agents/worktrees/allocation.js";
import type { WorktreeSourceStage, WorktreeWaitBudget } from "../agents/worktrees/types.js";
import {
  sanitizeTitleSource,
  attachmentTopic,
  localTitleLabels,
} from "../askpepio/local-session-title.js";
import { patchSessionEntryCore } from "../config/sessions/session-accessor.js";
import { captureSessionActorStorageOwner } from "../config/sessions/session-actor-storage-binding.js";
import { readSessionEntryReadOnlyInWorker } from "../config/sessions/session-entry-read-runtime.js";
import {
  sessionEntryCommitGuardOptions,
  composeSessionSourceAssertion,
  type SessionSourceAssertion,
} from "../config/sessions/session-source-authority.js";
import type { InternalSessionEntry as SessionEntry } from "../config/sessions/types.js";
import type { OpenClawConfig } from "../config/types.openclaw.js";
import { withTimeout } from "../infra/fs-safe.js";
import { parseAgentSessionKey } from "../sessions/session-key-utils.js";
import {
  SESSION_TITLE_SOURCE_MAX_CHARS,
  resolveSessionTitleSource,
} from "../sessions/session-title-source.js";
import { runWithAsyncWorkResources } from "../shared/async-work-resources.js";
import { getAsyncWorkSignal, trackAsyncWork } from "../shared/async-work-scope.js";
import type { SkillCommandSpec } from "../skills/types.js";
import type { ChatAttachment } from "./chat-attachments.js";
import { resolveStoredSessionKeyForAgentStore } from "./session-store-key.js";
import {
  hasExplicitSessionName,
  resolveExplicitSessionName,
  sessionTitleRequests,
} from "./session-title-state.js";
import { readSessionTitleFieldsFromTranscriptAsync } from "./session-transcript-title-reader.js";

type DashboardSessionTitleModelEntry = Pick<
  SessionEntry,
  | "agentHarnessId"
  | "agentRuntimeOverride"
  | "authProfileOverride"
  | "model"
  | "modelOverride"
  | "modelProvider"
  | "modelSelectionLocked"
  | "providerOverride"
>;

const DASHBOARD_SESSION_TITLE_MAX_CHARS = 60;
const WORKTREE_SESSION_TITLE_WAIT_MS = 30_000;
const DASHBOARD_SESSION_TITLE_PROMPT =
  "Generate a concise session title (3-6 words, max 60 characters) from the supplied source message. Use the language the message is written in, not the language of quoted literals, in sentence case: capitalize only the first word and words that language always capitalizes. No emoji. Return only the title.";

/** Never decode file contents for a separate title request. */
export function buildDashboardSessionTitleSource(params: {
  message: string;
  attachments?: readonly ChatAttachment[];
}): string {
  const message = params.message.trim();
  return !message && params.attachments?.length
    ? attachmentTopic(params.attachments)
    : truncateUtf16Safe(message, SESSION_TITLE_SOURCE_MAX_CHARS);
}

export function worktreeTitleInput(
  message: string | undefined,
  attachments: readonly ChatAttachment[] | undefined,
  locale?: string,
) {
  return {
    currentUserMessage: message,
    titleSource: buildDashboardSessionTitleSource({ message: message ?? "", attachments }),
    locale,
  };
}

type SessionTitleParams = {
  cfg: OpenClawConfig;
  agentId: string;
  entry?: SessionEntry;
  sessionId: string;
  sessionKey: string;
  storePath: string;
  locale?: string;
  currentUserMessage?: string;
  userMessage: string;
  commitGuard?: SessionSourceAssertion;
  withSource?: WorktreeSourceStage;
  retryFailedJoin?: boolean;
  operatorAuthority?: AdmittedRunOperatorAuthority;
  /** Settles with the turn this title overlapped; a failed label retries once after it. */
  retryAfter?: Promise<void>;
  onFallback?: () => void;
  onTitleStateChanged?: () => void;
};

function isAutoTitleSessionKey(sessionKey: string): boolean {
  const rest = parseAgentSessionKey(sessionKey)?.rest ?? "";
  return rest.startsWith("dashboard:") || rest.startsWith("ios-") || rest.startsWith("node-");
}

/** True when this interactive chat key should receive an automatic topic title. */
export function isDashboardSessionTitleCandidate(params: {
  sessionKey: string;
  userMessage: string;
}): boolean {
  const sourceText = params.userMessage.trim();
  return Boolean(sourceText && isAutoTitleSessionKey(params.sessionKey));
}

function resolveDashboardTitleAuthProfile(params: {
  cfg: OpenClawConfig;
  agentId: string;
  entry: DashboardSessionTitleModelEntry | undefined;
  regularProvider: string;
}): string | undefined {
  const sessionProfile = params.entry?.authProfileOverride?.trim();
  if (sessionProfile) {
    return sessionProfile;
  }
  const configuredRef = resolveNativeModelPrimary(params.cfg, params.agentId)?.trim();
  const configuredProfile = configuredRef
    ? splitTrailingAuthProfile(configuredRef).profile
    : undefined;
  if (!configuredProfile) {
    return undefined;
  }
  const configuredModel = resolveSessionModelRef(params.cfg, undefined, params.agentId);
  return configuredModel.provider === params.regularProvider ? configuredProfile : undefined;
}

// Introductions models put before the requested title, e.g. "Session title:",
// "Concise title for this session:" or "Sitzungstitel:"; topics such as
// "Fix button label:" stay part of the title.
const TITLE_LEAD_IN =
  /^(?:(?:concise|short|suggested|proposed|final|correct|session|chat|conversation|kurzer|kürzester|passender|richtiger|vorgeschlagener)\s+)?(?:(?:sitzungs|session-?|chat-?)?(?:title|titel)|label)(?:\s+(?:for|für)\s[^:]*)?\s*:\s*/iu;

function stripTitleLeadIn(line: string): { text: string; introduced: boolean } {
  const collapsed = line.replace(/\s+/g, " ").trim();
  const title = collapsed.replace(TITLE_LEAD_IN, "");
  // Markdown emphasis around the whole title is formatting, not title text.
  const text = (/^\*\*([^*]+)\*\*$/u.exec(title)?.[1] ?? title).trim();
  return { text, introduced: title !== collapsed };
}

// Opening quote → matching closing quote, shared by title extraction and wrapper removal.
const TITLE_QUOTE_PAIRS: Record<string, string> = {
  '"': '"',
  "'": "'",
  "`": "`",
  "„": "“",
  "“": "”",
  "«": "»",
  "»": "«",
  "‘": "’",
};

function quotesExactly(line: string, text: string): boolean {
  return Object.entries(TITLE_QUOTE_PAIRS).some(([open, close]) =>
    line.includes(`${open}${text}${close}`),
  );
}

function normalizeDashboardSessionTitle(raw: string): string | null {
  const lines = raw
    .replace(/\r/g, "")
    .split("\n")
    .map((line) => stripTitleLeadIn(line))
    .filter(({ text }) => text && !text.startsWith("```"));
  // A line ending in ":" introduces the next one instead of naming the session.
  const candidates = lines.filter(({ text }) => !text.endsWith(":"));
  const [first] = candidates;
  // Prefer a line the model introduced as the title ("Titel: …"), then a later line
  // that an over-long first line quotes exactly, as in "… a fitting title is "X".\n\nX".
  const chosen = (
    candidates.find(({ introduced }) => introduced) ??
    (first && first.text.length > DASHBOARD_SESSION_TITLE_MAX_CHARS
      ? candidates.slice(1).find(({ text }) => quotesExactly(first.text, text))
      : undefined) ??
    first ??
    lines[0]
  )?.text;
  // Missing bytes cannot be reconstructed. Let the existing label fallback retry.
  if (!chosen || chosen.endsWith(":") || sanitizeTitleSource(chosen) !== chosen.normalize("NFKC")) {
    return null;
  }
  const title = truncateUtf16Safe(chosen, DASHBOARD_SESSION_TITLE_MAX_CHARS);
  const quotes = /["'`„“”«»‘’]/gu;
  const pending: Array<{ index: number; close: string }> = [];
  const removed = new Set<number>();
  // Pair after truncation so a cut-off span cannot leave a dangling delimiter.
  for (const match of title.matchAll(quotes)) {
    const character = match[0];
    const index = match.index;
    const opening = pending.at(-1);
    const before = title.slice(0, index);
    const after = title.slice(index + 1);
    if (/['’]/u.test(character) && /[\p{L}\p{M}\p{N}]$/u.test(before)) {
      if (/^[\p{L}\p{M}\p{N}]/u.test(after)) {
        continue;
      }
      if (after || /s$/iu.test(before)) {
        // Look past contractions before treating a possessive as a wrapper's closer.
        const nextDelimiter = /‘|(?<![\p{L}\p{M}\p{N}])['’]|['’](?![\p{L}\p{M}\p{N}])/u.exec(after);
        if (
          opening?.close !== character ||
          (nextDelimiter?.[0] === character &&
            !/^[\p{L}\p{M}\p{N}]/u.test(after.slice(nextDelimiter.index + 1)))
        ) {
          continue;
        }
      }
    }
    if (opening?.close === character) {
      pending.pop();
      removed.delete(opening.index);
      if (/^[\s"'`„“”«»‘’]*$/u.test(title.slice(0, opening.index) + title.slice(index + 1))) {
        removed.add(opening.index);
        removed.add(index);
      }
    } else if (TITLE_QUOTE_PAIRS[character]) {
      pending.push({ index, close: TITLE_QUOTE_PAIRS[character] });
      removed.add(index);
    } else if (/[”’]/u.test(character)) {
      removed.add(index);
    }
  }
  const normalized = title
    .replace(quotes, (quote, index) => (removed.has(index) ? "" : quote))
    .trim();
  return /[^\s"'`„“”«»‘’]/u.test(normalized) ? normalized : null;
}

async function prepareTitleSkillCommands(params: {
  cfg: OpenClawConfig;
  agentId: string;
  entry?: SessionEntry;
  sessionKey?: string;
  assertCurrent?: () => void;
}): Promise<SkillCommandSpec[]> {
  const { prepareSkillCommandsForWorkspace } = await import("../skills/discovery/chat-commands.js");
  return await prepareSkillCommandsForWorkspace(
    {
      cfg: params.cfg,
      agentId: params.agentId,
      workspaceDir: resolveAgentWorkspaceDir(params.cfg, params.agentId),
      sessionEntry: params.entry,
      sessionKey: params.sessionKey,
    },
    params.assertCurrent,
  );
}

async function generateDashboardSessionTitle(params: {
  cfg: OpenClawConfig;
  agentId: string;
  entry?: DashboardSessionTitleModelEntry;
  locale?: string;
  sourceText: string;
  utilityOnly?: boolean;
  abortSignal?: AbortSignal;
  assertCurrent?: () => void;
  operatorAuthority?: AdmittedRunOperatorAuthority;
  retryAfter?: Promise<void>;
  onFallback?: () => void;
}): Promise<string | null> {
  params.assertCurrent?.();
  params.abortSignal?.throwIfAborted();
  const sourceText = params.sourceText;
  if (!sourceText) {
    // Leave the session unnamed so a later usable turn can still title it.
    return null;
  }
  const labels = localTitleLabels(params.locale, sourceText);
  if (
    sourceText === "图片分析" ||
    sourceText === "文档分析" ||
    sourceText === "表格分析" ||
    sourceText === "附件分析"
  ) {
    return labels[sourceText];
  }
  const regularModel = resolveSessionModelRef(params.cfg, params.entry, params.agentId);
  const agentHarnessRuntimeOverride = resolveSessionRuntimeOverrideForProvider({
    provider: regularModel.provider,
    entry: params.entry,
    cfg: params.cfg,
  });
  const preferredProfile = resolveDashboardTitleAuthProfile({
    cfg: params.cfg,
    agentId: params.agentId,
    entry: params.entry,
    regularProvider: regularModel.provider,
  });
  const regularModelRef = `${regularModel.provider}/${regularModel.model}${
    preferredProfile ? `@${preferredProfile}` : ""
  }`;
  const utilityModelRef = resolveUtilityModelRefForAgent({
    cfg: params.cfg,
    agentId: params.agentId,
    primaryProvider: regularModel.provider,
    primaryModelRef: regularModelRef,
  });
  const generateLabel = async (): Promise<string | null> => {
    try {
      const { generateConversationLabelWithFallback } =
        await import("../auto-reply/reply/conversation-label-generator.js");
      params.assertCurrent?.();
      params.abortSignal?.throwIfAborted();
      return await generateConversationLabelWithFallback({
        userMessage: sourceText,
        prompt: DASHBOARD_SESSION_TITLE_PROMPT,
        cfg: params.cfg,
        agentId: params.agentId,
        ...(agentHarnessRuntimeOverride ? { agentHarnessRuntimeOverride } : {}),
        ...(utilityModelRef ? { utilityModelRef } : {}),
        regularModelRef,
        ...(preferredProfile ? { preferredProfile } : {}),
        normalizeLabel: normalizeDashboardSessionTitle,
        maxLength: DASHBOARD_SESSION_TITLE_MAX_CHARS,
        abortSignal: params.abortSignal,
        assertCurrent: params.assertCurrent,
        operatorAuthority: params.operatorAuthority,
        ...(params.utilityOnly ? { utilityOnly: true } : {}),
      });
    } catch {
      params.assertCurrent?.();
      params.abortSignal?.throwIfAborted();
    }
    return null;
  };
  let title = await generateLabel();
  // A model that serves one request at a time queues this label behind the reply it
  // overlapped, so the label can time out before that slot frees. Retry once after it.
  if (!title && params.retryAfter) {
    await params.retryAfter;
    params.assertCurrent?.();
    params.abortSignal?.throwIfAborted();
    title = await generateLabel();
  }
  if (title) {
    return title;
  }
  // Speculative utility-only naming must not persist a provisional title that
  // would skip the healthy primary-model pass after send.
  if (params.utilityOnly) {
    return null;
  }
  // Saved titles also name Git branches; never persist raw prompt text as a fallback.
  params.onFallback?.();
  return labels.fallback;
}

/** Prepares a creation draft's title without creating or updating a session. */
export async function prepareDashboardSessionTitle(params: {
  cfg: OpenClawConfig;
  agentId: string;
  entry?: DashboardSessionTitleModelEntry;
  locale?: string;
  userMessage: string;
  abortSignal?: AbortSignal;
  assertCurrent?: () => void;
  operatorAuthority?: AdmittedRunOperatorAuthority;
}): Promise<string | null> {
  try {
    const sourceText =
      resolveSessionTitleSource(params.userMessage) ??
      resolveSessionTitleSource(
        params.userMessage,
        await prepareTitleSkillCommands({
          cfg: params.cfg,
          agentId: params.agentId,
          assertCurrent: params.assertCurrent,
        }),
      );
    return sourceText
      ? await generateDashboardSessionTitle({
          ...params,
          sourceText: sanitizeTitleSource(sourceText),
          utilityOnly: true,
        })
      : null;
  } catch {
    params.assertCurrent?.();
    params.abortSignal?.throwIfAborted();
    // Speculation is optional; a failed utility pass must not invent a title.
    return null;
  }
}

/** Worktree callers bound their own wait without cancelling another naming owner's request. */
export async function generateWorktreeSessionTitle(
  params: SessionTitleParams & {
    onError: (error: unknown) => void;
    waitBudget?: WorktreeWaitBudget;
  },
): Promise<string | undefined> {
  const scope = {
    agentId: params.agentId,
    sessionKey: resolveStoredSessionKeyForAgentStore(params),
    storePath: params.storePath,
  };
  const { waitBudget, ...titleParams } = params;
  const request = maybeGenerateSessionTitle(titleParams);
  try {
    await withTimeout(request, WORKTREE_SESSION_TITLE_WAIT_MS, "worktree title generation");
  } catch (error) {
    params.onError(error);
  }
  const readCurrent = async (assertSourceCurrent?: () => void) => {
    params.commitGuard?.();
    assertSourceCurrent?.();
    const current = await readSessionEntryReadOnlyInWorker(scope, () => {
      params.commitGuard?.();
      assertSourceCurrent?.();
    });
    if (current?.sessionId !== params.sessionId) {
      throw new Error("Session changed while naming its worktree; retry from the current session.");
    }
    return resolveExplicitSessionName(current);
  };
  return params.withSource
    ? await withWorktreeSourceWait(params.withSource, waitBudget, (source) =>
        readCurrent(source.assertCurrent),
      )
    : readCurrent();
}

export async function maybeGenerateDashboardSessionTitle(
  params: SessionTitleParams,
): Promise<boolean> {
  if (!isDashboardSessionTitleCandidate(params)) {
    return false;
  }
  return await maybeGenerateSessionTitle({
    ...params,
    retryFailedJoin: true,
  });
}

/** Joins existing work; only the caller that persists a title returns true. */
export async function maybeGenerateSessionTitle(params: SessionTitleParams): Promise<boolean> {
  const sessionKey = resolveStoredSessionKeyForAgentStore(params);
  const scope = { agentId: params.agentId, sessionKey, storePath: params.storePath };
  const assertCurrent = () => params.commitGuard?.();
  const memory = captureSessionActorStorageOwner(scope, {
    assertCurrent,
    authorize: assertCurrent,
  });
  if (memory && !memory.owner?.readSession(sessionKey, memory.authority)?.entry) {
    return false;
  }
  const assertMemorySessionCurrent = memory?.owner?.captureSessionReadGuard(sessionKey);
  const assertMemoryCurrent = () => {
    assertMemorySessionCurrent?.();
    memory?.binding?.actor.assertReadable();
    memory?.authority.assertCurrent();
  };
  let entry = await readSessionEntryReadOnlyInWorker(scope, assertMemoryCurrent);
  // The background title task may start before the first turn creates its row.
  if (!entry && !memory && params.retryAfter) {
    await params.retryAfter;
    assertCurrent();
    entry = await readSessionEntryReadOnlyInWorker(scope, assertCurrent);
  }
  if (entry?.sessionId !== params.sessionId || hasExplicitSessionName(entry)) {
    return false;
  }
  const skillParams = {
    cfg: params.cfg,
    agentId: params.agentId,
    entry,
    sessionKey,
    assertCurrent: assertMemoryCurrent,
  };

  const requestTarget = {
    ...scope,
    sessionId: params.sessionId,
  };
  const existing = sessionTitleRequests.get(requestTarget);
  if (existing) {
    const persisted = await (params.retryFailedJoin ? existing.catch(() => false) : existing);
    assertMemoryCurrent();
    // A failed join can retry once with fresh session state and this caller's authority.
    return !persisted && params.retryFailedJoin
      ? await maybeGenerateSessionTitle({ ...params, retryFailedJoin: false })
      : false;
  }

  const finish = async (generation: Promise<string | null>) => {
    const displayName = await generation;
    if (!displayName) {
      return false;
    }
    const persist = async (assertSourceCurrent?: SessionSourceAssertion) => {
      const assertCommitAllowed = composeSessionSourceAssertion([
        params.commitGuard,
        assertSourceCurrent,
        ...(memory ? [assertMemoryCurrent] : []),
      ]);
      if (assertSourceCurrent) {
        assertCommitAllowed?.();
      }
      let persisted = false;
      await patchSessionEntryCore(
        scope,
        (current) => {
          if (current.sessionId !== params.sessionId || hasExplicitSessionName(current)) {
            return null;
          }
          persisted = true;
          return { displayName };
        },
        {
          requireWriteSuccess: true,
          ...sessionEntryCommitGuardOptions(assertCommitAllowed),
        },
      );
      return persisted;
    };
    return params.withSource
      ? await params.withSource((source) => persist(source.assertCurrent))
      : await persist();
  };

  const run = async () => {
    // Select the first usable task, not an earlier control-only turn. Carry the
    // same prepared command metadata through history selection and generation.
    const skillCommands = await prepareTitleSkillCommands(skillParams);
    const transcriptScope = {
      agentId: params.agentId,
      sessionEntry: entry,
      sessionId: params.sessionId,
      sessionKey,
      storePath: params.storePath,
    };
    const transcriptSource = (
      await readSessionTitleFieldsFromTranscriptAsync(transcriptScope, { skillCommands })
    ).firstUserMessage;
    assertMemoryCurrent();
    // A persisted attachment envelope may arrive before the background title writer.
    const useAttachmentTopic =
      params.currentUserMessage?.trim() === "" &&
      /^(?:\[media attached:|<file\b)/i.test(transcriptSource ?? "");
    const transcriptText = useAttachmentTopic ? "" : (transcriptSource ?? "");
    const currentText = resolveSessionTitleSource(params.currentUserMessage ?? "", skillCommands);
    // A first-turn transcript may win the persistence race before title work starts.
    // When it is the current turn, retain the supplied attachment-enriched source.
    const pendingSource = resolveSessionTitleSource(
      entry.pendingWorktree?.titleSource ?? "",
      skillCommands,
    );
    let sourceText = "";
    for (const candidate of [
      pendingSource,
      currentText && currentText === transcriptText ? null : transcriptText,
      resolveSessionTitleSource(params.userMessage, skillCommands),
    ]) {
      if (candidate) {
        sourceText = sanitizeTitleSource(candidate);
        if (sourceText) {
          break;
        }
      }
    }
    if (!sourceText) {
      return false;
    }

    const generate = (abortSignal?: AbortSignal) =>
      generateDashboardSessionTitle({
        cfg: params.cfg,
        agentId: params.agentId,
        entry: params.entry ?? entry,
        sourceText,
        locale: params.locale,
        operatorAuthority: params.operatorAuthority,
        ...(abortSignal ? { abortSignal } : {}),
        ...(params.retryAfter ? { retryAfter: params.retryAfter } : {}),
        onFallback: params.onFallback,
        ...(memory ? { assertCurrent: assertMemoryCurrent } : {}),
      });
    const withSource = params.withSource;
    if (!withSource) {
      params.commitGuard?.();
      return await finish(generate());
    }
    return await runWithAsyncWorkResources(
      async () => {
        const runInGenerationContext = AsyncLocalStorage.snapshot();
        const pending = await withSource((source) => {
          params.commitGuard?.();
          source.assertCurrent();
          // Release source custody during inference; reacquire it only to persist.
          const completion = runInGenerationContext(() =>
            trackAsyncWork(() => generate(getAsyncWorkSignal())),
          );
          void completion.catch(() => undefined);
          return { completion };
        });
        return await finish(pending.completion);
      },
      { cancelOnError: true },
    );
  };
  return await sessionTitleRequests.run(requestTarget, run, params.onTitleStateChanged);
}
