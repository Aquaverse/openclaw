import type { AssistantMessage } from "../../../llm/types.js";
import type { ProviderRouteOverridePresence } from "../../../plugin-sdk/provider-model-types.js";
import type { AuthProfileFailureReason, AuthProfileStore } from "../../auth-profiles.js";
import type { ResolvedProviderAuth } from "../../model-auth.js";
import type { EmbeddedRunReplayState } from "../replay-state.js";
import type { TraceAttempt } from "../types.js";
import type { EmbeddedRunContextRecoveryState } from "./context-recovery-state.js";
import type { EmbeddedRunFailoverRetryController } from "./failover-retry-controller.js";
import type { RunEmbeddedAgentInternalParams as TerminalRunParams } from "./internal-params.js";
import type { createEmbeddedRunSessionPromptState } from "./session-prompt-state.js";
import type { EmbeddedRunTerminalState } from "./terminal-outcome.js";
import type { prepareEmbeddedRunTerminal } from "./terminal-preparation.js";
import type { EmbeddedRunTerminalRetryState } from "./terminal-retry-state.js";
import type { EmbeddedRunAttemptResult } from "./types.js";
export type EmbeddedRunTerminalInput = {
  runParams: TerminalRunParams;
  prepared: ReturnType<typeof prepareEmbeddedRunTerminal>;
  firstDispatch?: boolean;
  retryState: EmbeddedRunTerminalRetryState;
  attempt: EmbeddedRunAttemptResult;
  attemptAssistant?: AssistantMessage;
  activeErrorContext: { provider: string; model: string };
  modelApi: string | undefined;
  executionContract: string | undefined;
  terminalState: EmbeddedRunTerminalState;
  attemptCompactionCount: number;
  replayState: EmbeddedRunReplayState;
  sessionPromptState: Pick<
    Awaited<ReturnType<typeof createEmbeddedRunSessionPromptState>>,
    | "activePrompt"
    | "suppressNextUserMessagePersistence"
    | "activateInternalPrompt"
    | "markOwnedTranscriptRetry"
    | "activateCompactionContinuation"
    | "clearCompactionContinuation"
  >;
  readTerminalToolPresentation: () => string | undefined;
  resolveReplayInvalid: (incompleteTurnText?: string | null) => boolean;
  setTerminalLifecycleMeta: NonNullable<EmbeddedRunAttemptResult["setTerminalLifecycleMeta"]>;
  maybeMarkAuthProfileFailure: EmbeddedRunFailoverRetryController["maybeMarkAuthProfileFailure"];
  assistantProfileFailureReason?: AuthProfileFailureReason | null;
  startedAtMs: number;
  provider: string;
  modelId: string;
  modelTransportId: string;
  modelTransportApi: string;
  modelTransportBaseUrl?: string;
  requestTransportOverrides?: ProviderRouteOverridePresence;
  authProfileId?: string;
  profileFailureStore: AuthProfileStore;
  attemptAuthProfileStore: AuthProfileStore;
  apiKeyInfo: ResolvedProviderAuth | null;
  agentHarnessId: string;
  settledTurnFinalizationOutcome: "not-attempted" | "answered" | "failed";
  pluginHarnessOwnsTransport: boolean;
  pluginHarnessOwnsAuthBootstrap: boolean;
  traceAttempts: TraceAttempt[];
  thinkLevel?: string;
  contextRecoveryState: EmbeddedRunContextRecoveryState;
};
