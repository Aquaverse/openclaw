import { createMemo } from "solid-js";
import { resolveCronSessionTargetSessionKey } from "../../../../src/cron/session-target.js";
import { isIncognitoSessionKey } from "../../../../src/shared/incognito-session-key.js";
import type { CronJob } from "../../api/types.ts";
import type { ApplicationContext } from "../../app/context.ts";
import { projectsForGateway } from "../../lib/projects.ts";
import { projectOwner, projectSource } from "../../lib/reactive/projection.ts";
import { parseAgentSessionKey, resolveUiDefaultAgentId } from "../../lib/sessions/session-key.ts";
import type { SessionRowObservation, SessionRowTarget } from "../../lib/sessions/session-types.ts";

function observeProjectId(sessions: ApplicationContext["sessions"], target: SessionRowTarget) {
  let observation: SessionRowObservation | undefined;
  // Reserve one line while a bound session is loading. Undefined means no project.
  let pending = false;
  return projectSource(target, {
    read: () => observation?.row?.projectId ?? (pending ? null : undefined),
    equality: Object.is,
    subscribe(binding, notify) {
      const refresh = () => {
        const reconcile = observation?.captureReconcile();
        if (reconcile) {
          void sessions
            .describe({ ...binding, includeDerivedTitles: false, includeLastMessage: false })
            .then(
              ({ session }) => reconcile(session ?? undefined),
              () => undefined,
            )
            .finally(() => {
              if (pending && observation?.isCurrent()) {
                pending = false;
                notify();
              }
            });
        }
      };
      observation = sessions.observeRow(binding, notify, { onInvalidate: refresh });
      // Sidebar projections omit projectId. An absent field there says nothing about ownership.
      if (!observation.hasObserved || (observation.row?.rowMode && !observation.row.projectId)) {
        pending = true;
        refresh();
      }
      return () => observation?.dispose();
    },
  }).read;
}

export function createScheduleProjects(app: ApplicationContext, connected: () => boolean) {
  const catalog = projectOwner(projectsForGateway(app.gateway), (owner) => owner.snapshot);
  const projectNames = createMemo(
    () => {
      const { result, error } = catalog.read();
      if (!result && !error) {
        return null;
      }
      const names = new Map<string, string>();
      for (const project of result?.projects ?? []) {
        if (project.source === "registered" || project.source === "cloned") {
          names.set(project.id, project.displayName.trim());
        }
      }
      return names;
    },
    { lazy: true },
  );

  return (job: () => CronJob) => {
    // Match offline alerts: the creator takes priority over a separate delivery route.
    const binding = createMemo(
      () => {
        const { owner, sessionTarget, sessionKey, agentId } = job();
        const key =
          owner?.sessionKey ?? resolveCronSessionTargetSessionKey(sessionTarget) ?? sessionKey;
        if (!connected() || !key || isIncognitoSessionKey(key)) {
          return;
        }
        const scope = app.sessions.captureConnectionScope();
        if (!scope) {
          return;
        }
        const agent = owner?.sessionKey
          ? owner.agentId
          : (agentId ?? parseAgentSessionKey(sessionKey)?.agentId);
        return {
          scope,
          key,
          agentId:
            parseAgentSessionKey(key)?.agentId ??
            agent ??
            resolveUiDefaultAgentId(app.gateway.snapshot),
        };
      },
      {
        equals: (a, b) =>
          a?.key === b?.key &&
          a?.agentId === b?.agentId &&
          a?.scope.client === b?.scope.client &&
          a?.scope.epoch === b?.scope.epoch,
      },
    );
    const projectId = createMemo(() => {
      const target = binding();
      return target && observeProjectId(app.sessions, { key: target.key, agentId: target.agentId });
    });
    return () => {
      const id = projectId()?.();
      if (!id) {
        return id;
      }
      const names = projectNames();
      return names && names.get(id);
    };
  };
}
