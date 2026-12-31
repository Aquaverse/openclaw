import { CLEANUP_DEFAULT_SIZE, CLEANUP_PAGE_SIZES } from "../src/cleanup-ui.js";
import { PEOPLE_SEGS, PERSON_TABS, type PeopleSeg, type PersonTab } from "../src/people-ui.js";
// Page routing for the Nexus Control UI module. The state lives in the host's page parameters (`p.view`, `p.task`), so
// reload and the browser's back button work without any state of our own. The shared renderers (src/ui-render.ts) write
// their links against a placeholder base; this file maps those placeholder links to routes and back.
import {
  EMPTY_FILTER,
  filterToParams,
  parseTaskFilter,
  type TaskFilter,
} from "../src/task-query.js";
import {
  DEFAULT_FILE_QUERY,
  fileQueryToParams,
  parseFileQuery,
  type FileQuery,
} from "../src/vault-ui.js";
import { WORK_PRIMARY_STATES, type WorkPrimaryState } from "../src/work/types.js";

/** The Work page filter: one state segment and a keyword. Both optional; none means "all". */
export type WorkFilter = { state?: WorkPrimaryState; q?: string };

/** The People page: the segment of the list, a name search, the person shown and the tab of that person. All optional. */
export type PeopleQuery = {
  personId?: string;
  seg?: PeopleSeg;
  tab?: PersonTab;
  q?: string;
  /** The typed name chosen on the "to confirm" segment (its group key; a name is not an id, so it has its own parameter). */
  typed?: string;
};

/** The clear-people page: a name search, the page (1-based) and the page size (50 unless chosen). */
export type CleanupQuery = { q?: string; page: number; size: number };

export type NexusRoute =
  | { view: "dashboard"; attention?: "all" }
  | { view: "tasks"; filter: TaskFilter }
  | ({ view: "works" } & WorkFilter)
  | ({ view: "work"; workId: string } & WorkFilter)
  | { view: "task"; taskId: string }
  | ({ view: "people" } & PeopleQuery)
  | { view: "preferences" }
  /** The Goals page: the segment of the list (in progress or done) and the goal shown in the detail pane. */
  | { view: "goals"; seg?: "done"; goalId?: string }
  | { view: "receipts" }
  | ({ view: "cleanup" } & CleanupQuery)
  | ({ view: "files" } & FileQuery);

/** The clear-people page with nothing chosen. */
export const CLEANUP_HOME: Extract<NexusRoute, { view: "cleanup" }> = {
  view: "cleanup",
  page: 1,
  size: CLEANUP_DEFAULT_SIZE,
};

/** The search, page and size of a clear-people link; anything unknown falls back to the default. */
export function parseCleanupQuery(get: (name: string) => string | undefined): CleanupQuery {
  const q = (get("q") ?? "").trim().slice(0, WORK_Q_MAX);
  const page = Math.floor(Number(get("page")));
  const size = Number(get("size"));
  return {
    ...(q ? { q } : {}),
    page: Number.isFinite(page) && page >= 1 ? Math.min(page, 100_000) : 1,
    size: (CLEANUP_PAGE_SIZES as readonly number[]).includes(size) ? size : CLEANUP_DEFAULT_SIZE,
  };
}

const cleanupParams = (route: CleanupQuery): Record<string, string> => ({
  view: "cleanup",
  ...(route.q ? { q: route.q } : {}),
  ...(route.page > 1 ? { page: String(route.page) } : {}),
  ...(route.size !== CLEANUP_DEFAULT_SIZE ? { size: String(route.size) } : {}),
});

/** The unfiltered first page of the list. */
export const TASKS_HOME: NexusRoute = { view: "tasks", filter: EMPTY_FILTER };
/** The first page of the "all files" tab. */
export const FILES_HOME: Extract<NexusRoute, { view: "files" }> = {
  view: "files",
  ...DEFAULT_FILE_QUERY,
};

/** Placeholder link base handed to the renderers; the module rewrites every such link into a host navigation. */
export const NAV_BASE = "nexus-nav:";

const TASK_ID = /^[A-Za-z0-9._-]{1,64}$/;
const WORK_Q_MAX = 100;

/** The state and keyword of a Work page link; anything unknown is dropped rather than guessed. */
export function parseWorkFilter(get: (name: string) => string | undefined): WorkFilter {
  const state = WORK_PRIMARY_STATES.find((known) => known === get("state"));
  const q = (get("q") ?? "").trim().slice(0, WORK_Q_MAX);
  return { ...(state ? { state } : {}), ...(q ? { q } : {}) };
}

const workFilterParams = (filter: WorkFilter): Record<string, string> => ({
  ...(filter.state ? { state: filter.state } : {}),
  ...(filter.q ? { q: filter.q } : {}),
});

/** The segment and tab of a People page link; anything unknown is dropped rather than guessed. */
function parsePeopleQuery(
  get: (name: string) => string | undefined,
  personId: string | undefined,
): PeopleQuery {
  const seg = PEOPLE_SEGS.find((known) => known === get("seg"));
  const tab = PERSON_TABS.find((known) => known === get("tab"));
  const q = (get("q") ?? "").trim().slice(0, WORK_Q_MAX);
  const typed = (get("typed") ?? "").slice(0, WORK_Q_MAX);
  return {
    ...(personId !== undefined && TASK_ID.test(personId) ? { personId } : {}),
    ...(seg ? { seg } : {}),
    ...(tab ? { tab } : {}),
    ...(q ? { q } : {}),
    // Only the "to confirm" segment has typed names; elsewhere the parameter means nothing.
    ...(seg === "pending" && typed ? { typed } : {}),
  };
}

const peopleParams = (route: PeopleQuery): Record<string, string> => ({
  ...(route.personId ? { person: route.personId } : {}),
  ...(route.seg ? { seg: route.seg } : {}),
  ...(route.tab ? { tab: route.tab } : {}),
  ...(route.q ? { q: route.q } : {}),
  ...(route.typed ? { typed: route.typed } : {}),
});

/** The People page with nothing chosen. */
export const PEOPLE_HOME: NexusRoute = { view: "people" };

/** The Work page with nothing chosen. */
export const WORKS_HOME: NexusRoute = { view: "works" };
/** The Dashboard, the first destination of the rail. */
export const DASHBOARD_HOME: NexusRoute = { view: "dashboard" };

export function parseRoute(props: Readonly<Record<string, string>>): NexusRoute {
  const task = props.task;
  if (props.view === "dashboard") {
    return props.attention === "all" ? { view: "dashboard", attention: "all" } : DASHBOARD_HOME;
  }
  if (props.view === "task" && task !== undefined && TASK_ID.test(task)) {
    return { view: "task", taskId: task };
  }
  if (props.view === "work" && props.work !== undefined && TASK_ID.test(props.work)) {
    return { view: "work", workId: props.work, ...parseWorkFilter((name) => props[name]) };
  }
  if (props.view === "works" || props.view === "work") {
    return { view: "works", ...parseWorkFilter((name) => props[name]) };
  }
  if (props.view === "people") {
    return { view: "people", ...parsePeopleQuery((name) => props[name], props.person) };
  }
  if (props.view === "preferences") {
    return { view: "preferences" };
  }
  if (props.view === "receipts") {
    return { view: "receipts" };
  }
  if (props.view === "goals") {
    return {
      view: "goals",
      ...(props.seg === "done" ? { seg: "done" as const } : {}),
      ...(props.goal !== undefined && TASK_ID.test(props.goal) ? { goalId: props.goal } : {}),
    };
  }
  if (props.view === "cleanup") {
    return { view: "cleanup", ...parseCleanupQuery((name) => props[name]) };
  }
  if (props.view === "files") {
    return { view: "files", ...parseFileQuery((name) => props[name]) };
  }
  return { view: "tasks", filter: parseTaskFilter((name) => props[name]) };
}

/** Host page parameters for a route; the unfiltered first page of the list has none. */
export function routeParams(route: NexusRoute): Record<string, string> {
  switch (route.view) {
    case "dashboard":
      return route.attention
        ? { view: "dashboard", attention: route.attention }
        : { view: "dashboard" };
    case "task":
      return { view: "task", task: route.taskId };
    case "tasks":
      return filterToParams(route.filter);
    case "works":
      return { view: "works", ...workFilterParams(route) };
    case "work":
      return { view: "work", work: route.workId, ...workFilterParams(route) };
    case "files":
      return { view: "files", ...fileQueryToParams(route) };
    case "people":
      return { view: "people", ...peopleParams(route) };
    case "cleanup":
      return cleanupParams(route);
    case "goals":
      return {
        view: "goals",
        ...(route.seg === "done" ? { seg: "done" } : {}),
        ...(route.goalId ? { goal: route.goalId } : {}),
      };
    default:
      return { view: route.view };
  }
}

/** Maps a renderer link (`nexus-nav:/tasks/T1`, `nexus-nav:/`) to a route; anything else is not ours. */
export function routeFromHref(href: string): NexusRoute | undefined {
  if (!href.startsWith(NAV_BASE)) {
    return undefined;
  }
  const rest = href.slice(NAV_BASE.length);
  const queryAt = rest.indexOf("?");
  const path = queryAt === -1 ? rest : rest.slice(0, queryAt);
  const query = new URLSearchParams(queryAt === -1 ? "" : rest.slice(queryAt + 1));
  const segments = path.split("/").filter((segment) => segment !== "");
  const [first, second] = segments;
  if (segments.length === 0) {
    return { view: "tasks", filter: parseTaskFilter((name) => query.get(name) ?? undefined) };
  }
  if (first === "works" && segments.length === 1) {
    return { view: "works", ...parseWorkFilter((name) => query.get(name) ?? undefined) };
  }
  if (first === "works" && second !== undefined && segments.length === 2) {
    return TASK_ID.test(second)
      ? { view: "work", workId: second, ...parseWorkFilter((name) => query.get(name) ?? undefined) }
      : undefined;
  }
  if (first === "people" && segments.length <= 2) {
    const get = (name: string) => query.get(name) ?? undefined;
    if (second !== undefined && !TASK_ID.test(second)) {
      return undefined;
    }
    return { view: "people", ...parsePeopleQuery(get, second) };
  }
  if (first === "tasks" && second !== undefined && segments.length === 2) {
    return TASK_ID.test(second) ? { view: "task", taskId: second } : undefined;
  }
  if (first === "goals" && segments.length <= 2) {
    if (second !== undefined && !TASK_ID.test(second)) {
      return undefined;
    }
    return {
      view: "goals",
      ...(query.get("seg") === "done" ? { seg: "done" as const } : {}),
      ...(second !== undefined ? { goalId: second } : {}),
    };
  }
  if (segments.length === 1 && (first === "preferences" || first === "receipts")) {
    return { view: first };
  }
  if (segments.length === 1 && first === "dashboard") {
    return query.get("attention") === "all"
      ? { view: "dashboard", attention: "all" }
      : DASHBOARD_HOME;
  }
  if (segments.length === 1 && first === "cleanup") {
    return { view: "cleanup", ...parseCleanupQuery((name) => query.get(name) ?? undefined) };
  }
  if (segments.length === 1 && first === "files") {
    return { view: "files", ...parseFileQuery((name) => query.get(name) ?? undefined) };
  }
  return undefined;
}
