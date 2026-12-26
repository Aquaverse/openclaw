import { resolveDispatchResetAdmission } from "./dispatch-from-config.context.js";
import type { DispatchReplyOperationCoordinatorParams } from "./dispatch-from-config.types.js";
import { restoreArchivedDispatchSession } from "./dispatch-session-archive.js";

export async function prepareDispatchSession(
  params: DispatchReplyOperationCoordinatorParams,
  hasPluginOwnedBinding: boolean,
  getPreDispatchAbortSignal: () => AbortSignal | undefined,
) {
  params.operationSessionStoreEntry.entry = await params.traceReplyPhase(
    "reply.restore_archive",
    () =>
      restoreArchivedDispatchSession({
        assertCurrent: () => getPreDispatchAbortSignal()?.throwIfAborted(),
        ctx: params.ctx,
        entry: params.operationSessionStoreEntry.entry,
        hasPluginOwnedBinding,
        placementContext: params.sessionWorkerPlacementContext,
        sessionKey: params.dispatchOperationSessionKey,
        storePath: params.operationSessionStoreEntry.storePath,
      }),
  );
  return params.traceReplyPhase("reply.reset_check", () =>
    resolveDispatchResetAdmission({
      agentId: params.agentId,
      cfg: params.cfg,
      ctx: params.ctx,
      entry: params.operationSessionStoreEntry.entry,
      hasPluginOwnedBinding,
      sessionKey: params.dispatchOperationSessionKey,
    }),
  );
}
