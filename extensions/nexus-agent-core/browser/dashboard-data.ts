// Reads of the Dashboard. It observes: three list reads and one count, every one of them optional except the Work count
// (without it there is no page). The store is never reached directly, so the dashboard sees exactly what any RPC client
// would, and nothing here writes.
import type { CounterpartSummary } from "../src/counterpart/types.js";
import { renderDashboard } from "../src/dashboard-ui.js";
import { DEFAULT_LANG, tr, type Lang } from "../src/i18n.js";
import type { DecisionRecord } from "../src/store/decision-types.js";
import type { WorkView } from "../src/store/work-facts.js";
import type { WorkCounts } from "../src/work-ui.js";
import { EMPTY_MODEL } from "./actions.ts";
import type { NexusFeatures, NexusRequest, NexusView } from "./data.ts";
import { NAV_BASE } from "./route.ts";

/** How many works the page reads for its attention and "recently updated" blocks. */
const WORKS_READ = 60;

async function optional<T>(read: () => Promise<T>): Promise<T | undefined> {
  try {
    return await read();
  } catch {
    return undefined;
  }
}

export async function loadDashboardView(
  request: NexusRequest,
  features: NexusFeatures,
  options: { lang?: Lang; actions?: boolean; attentionOnly?: boolean } = {},
): Promise<NexusView> {
  const lang = options.lang ?? DEFAULT_LANG;
  if (features.works !== true) {
    return {
      title: tr(lang, "title.dashboard"),
      html: `<p class="ea-empty">${tr(lang, "dash.unavailable")}</p>`,
      model: EMPTY_MODEL,
    };
  }
  const now = Date.now();
  async function readWorks() {
    // Keep recent completions, but never let them push older live alerts out of the preview.
    const recent = options.attentionOnly
      ? undefined
      : await request<{ works: WorkView[]; total?: number }>("nexus.work.list", {
          limit: WORKS_READ,
          offset: 0,
          order: "recent",
        });
    if (recent && (recent.total ?? 0) <= (recent.works?.length ?? 0)) {
      return recent.works ?? [];
    }
    const works: WorkView[] = [];
    const limit = 200;
    let total: number;
    do {
      const page = await request<{ works: WorkView[]; total?: number }>("nexus.work.list", {
        limit,
        offset: works.length,
        order: "recent",
        states: ["needs_you", "blocked", "in_progress"],
      });
      if (!page.works?.length) {
        break;
      }
      works.push(...page.works);
      total = page.total ?? works.length;
    } while (works.length < total);
    const unique = new Map<string, WorkView>();
    for (const view of recent?.works ?? []) {
      if (view.state.primary === "done" || view.state.primary === "ended_incomplete") {
        unique.set(view.work.id, view);
      }
    }
    for (const view of works) {
      unique.set(view.work.id, view);
    }
    return [...unique.values()];
  }
  const [counts, listed, decisions, people] = await Promise.all([
    request<WorkCounts>("nexus.work.counts", { top: 0 }),
    readWorks(),
    optional(() =>
      request<{ decisions: DecisionRecord[] }>("nexus.decision.list", {
        statuses: ["pending"],
        limit: 50,
      }),
    ),
    optional(() =>
      request<{ items: CounterpartSummary[] }>("nexus.counterpart.list", {
        attention: true,
        limit: 4,
        order: "name",
      }),
    ),
  ]);
  return {
    title: tr(lang, "title.dashboard"),
    html: renderDashboard(
      {
        counts,
        works: listed,
        decisions: decisions?.decisions ?? [],
        counterparts: people?.items ?? [],
        now,
      },
      {
        lang,
        basePath: NAV_BASE,
        actions: options.actions === true,
        attentionOnly: options.attentionOnly === true,
      },
    ),
    model: { ...EMPTY_MODEL, decisions: decisions?.decisions ?? [] },
  };
}
