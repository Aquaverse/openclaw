import path from "node:path";
import { tryResolveCronJobEffectiveAgentId } from "../cron/agent-id.js";
import { isManagedMaintenanceJob } from "../cron/maintenance-job.js";
import type { CronServiceContract } from "../cron/service-contract.js";
import { resolveCronSessionTargetSessionKey } from "../cron/session-target.js";
import type { CronJob } from "../cron/types.js";
import type { GatewayRequestContext } from "../gateway/server-methods/types.js";
import { isIncognitoSessionKey } from "../routing/session-key.js";
import { readSetupAutomationIds } from "./automation-visibility.js";

function label(value: string | undefined, limit: number) {
  const text = value?.replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, " ").trim();
  if (!text || text.startsWith("/") || text.startsWith("~/") || text.includes("\\")) {
    return "";
  }
  return [...text].slice(0, limit).join("");
}

export function projectLabel(displayName: string, repoRoot: string) {
  const name = label(displayName, 128);
  // A synthesized checkout basename is private even when it looks like a title.
  return name.includes("/") || name === label(path.basename(repoRoot), 128) ? "" : name;
}

export function planSession(job: CronJob, fallback?: string) {
  const key =
    job.owner?.sessionKey ??
    resolveCronSessionTargetSessionKey(job.sessionTarget) ??
    job.sessionKey;
  if (!key || isIncognitoSessionKey(key)) {
    return;
  }
  const agentId = job.owner?.sessionKey
    ? job.owner.agentId
    : tryResolveCronJobEffectiveAgentId(job, fallback);
  return { key, agentId: key.startsWith("agent:") ? undefined : agentId };
}

async function projectNames(context: GatewayRequestContext, jobs: CronJob[]) {
  const result = new Map<string, string>();
  const sessions = new Map<string, { key: string; agentId?: string; ids: string[] }>();
  for (const job of jobs) {
    const binding = planSession(job, context.cron.getDefaultAgentId());
    if (binding) {
      const id = JSON.stringify(binding);
      const group = sessions.get(id) ?? { ...binding, ids: [] };
      group.ids.push(job.id);
      sessions.set(id, group);
    }
  }
  if (!sessions.size) {
    return result;
  }
  const { listProjectRegistry } = await import("../projects/project-registry.js");
  const names = new Map<string, string>();
  for (const project of await listProjectRegistry(context.getRuntimeConfig())) {
    if (project.source === "registered" || project.source === "cloned") {
      const name = projectLabel(project.displayName, project.repoRoot);
      if (name) {
        names.set(project.id, name);
      }
    }
  }
  if (!names.size) {
    return result;
  }
  const { requireSessionRowProjection } =
    await import("../gateway/session-row-projection-access.js");
  const { resolveRequestedSessionAgentId } = await import("../gateway/session-request-agent.js");
  const projection = requireSessionRowProjection(context);
  // Prepare only the distinct creator conversations, without reading transcripts.
  return projection.withPreparedExactRows(
    (cfg) =>
      [...sessions.values()].flatMap(({ key, agentId }) => {
        const resolved = resolveRequestedSessionAgentId(cfg, key, agentId, "read");
        return resolved.ok ? [{ key, agentId: resolved.agentId }] : [];
      }),
    (read) => {
      for (const { key, agentId, ids } of sessions.values()) {
        const resolved = resolveRequestedSessionAgentId(read.state.cfg, key, agentId, "read");
        if (!resolved.ok) {
          continue;
        }
        const project = read.describe({ key, agentId: resolved.agentId })?.entry.projectId;
        const name = project && names.get(project);
        if (name) {
          for (const id of ids) {
            result.set(id, name);
          }
        }
      }
      return result;
    },
    { includeAncestors: false },
  );
}

function localZone(user: string | undefined, timezone: string) {
  try {
    return user?.trim()
      ? new Intl.DateTimeFormat("en", { timeZone: user.trim() }).resolvedOptions().timeZone
      : timezone;
  } catch {
    return timezone;
  }
}

// Never spread a job, schedule, or payload into an account-service request.
// In particular, job.name may have been inferred from a private prompt.
export function alertPlans(
  jobs: CronJob[],
  timezone: string,
  userTimezone?: string,
  projects = new Map<string, string>(),
) {
  const userZone = localZone(userTimezone, timezone);
  const plans = [];
  for (const job of jobs) {
    const { schedule, activeHours: hours } = job;
    const timed = ["at", "every", "cron"].includes(schedule.kind);
    if (
      !job.enabled ||
      isManagedMaintenanceJob(job) ||
      (timed
        ? job.state.nextRunAtMs == null
        : !["event", "stream", "on-exit"].includes(schedule.kind))
    ) {
      continue;
    }
    let zone = hours?.timezone;
    if (!zone || zone === "user") {
      zone = userZone;
    } else if (zone === "local") {
      zone = timezone;
    }
    plans.push({
      id: job.id,
      name: label(job.displayName, 254),
      project_name: projects.get(job.id),
      kind: schedule.kind,
      next_ms: timed ? job.state.nextRunAtMs : undefined,
      every_ms: schedule.kind === "every" && !job.pacing ? schedule.everyMs : undefined,
      ...(schedule.kind === "cron" && !job.pacing
        ? { expr: schedule.expr, tz: schedule.tz ?? timezone, stagger_ms: schedule.staggerMs }
        : {}),
      active_hours: hours ? { start: hours.start, end: hours.end, timezone: zone } : undefined,
    });
  }
  return plans.toSorted((a, b) => a.id.localeCompare(b.id));
}

export async function scheduleSnapshot(
  cron: Pick<CronServiceContract, "list">,
  context: GatewayRequestContext,
  language: string,
) {
  const hidden = await readSetupAutomationIds(context);
  // list() makes one selection under the cron store lock. Copy only the public
  // fields before awaiting lookups so later scheduler mutations cannot mix revisions.
  const jobs = (await cron.list()).filter(
    (job) => !hidden.has(job.id) && !isManagedMaintenanceJob(job),
  );
  if (jobs.length > 2000) {
    throw new Error("Too many automation schedules");
  }
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const plans = alertPlans(
    jobs,
    timezone,
    context.getRuntimeConfig().agents?.defaults?.userTimezone,
  );
  let timer: NodeJS.Timeout | undefined;
  try {
    const names = await Promise.race([
      projectNames(context, jobs),
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), 3000).unref();
      }),
    ]);
    for (const plan of plans) {
      plan.project_name = names?.get(plan.id);
    }
  } catch {
    // A missing project must not prevent a schedule change or deletion from syncing.
  } finally {
    clearTimeout(timer);
  }
  return { language, timezone, plans };
}
