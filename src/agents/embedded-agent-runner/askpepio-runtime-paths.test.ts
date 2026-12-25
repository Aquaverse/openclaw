import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, expect, it, vi } from "vitest";
import { useAutoCleanupTempDirTracker } from "../../../test/helpers/temp-dir.js";
import { resolveAskPepioRuntimePaths } from "../askpepio-runtime-paths.js";
import { createCoreCodingTools } from "../core-coding-tools.js";
import {
  buildSystemPromptRouteKey,
  prepareSessionSystemPrompt,
  retainEmbeddedSessionPromptState,
  clearEmbeddedSessionPromptStates,
} from "./session-prompt-state.js";

let runtime: ReturnType<typeof resolveAskPepioRuntimePaths>;
// mock-isolation: vary only the installed module location, keeping projection and read guards real.
vi.mock("../askpepio-runtime-paths.js", async (original) => ({
  ...(await original<typeof import("../askpepio-runtime-paths.js")>()),
  get askPepioRuntimePaths() {
    return runtime;
  },
}));
const tempDirs = useAutoCleanupTempDirTracker(afterEach);
const suffix = "lib/node_modules/openclaw";
const root = (home: string, build: string) => path.join(home, ".askpepio/runtime", build, suffix);
const install = (home: string, build: string) =>
  resolveAskPepioRuntimePaths(
    pathToFileURL(path.join(root(home, build), "dist/index.js")).href,
    home,
  );
const sessionId = "runtime-upgrade";
afterEach(() => {
  runtime = undefined;
  clearEmbeddedSessionPromptStates([sessionId]);
});

it("pins a fresh install immediately and starts a separate prefix on personal profile changes", () => {
  runtime = install("/Users/fixture", "one");
  using lease = retainEmbeddedSessionPromptState(sessionId);
  const run = (personalProfile: string) => {
    const result = prepareSessionSystemPrompt({
      state: lease.state,
      routeKey: buildSystemPromptRouteKey({ personalProfile }),
      systemPrompt: `<location>${root("~", "one")}/skills/a/SKILL.md</location>\n## Workspace\n${personalProfile}`,
      entries: [],
    });
    result.commit();
    return result;
  };
  const first = run("alpha");
  expect(first.seriesStatus).toBe("restarted:new");
  expect(first.systemPrompt).toContain("/runtime/current/");
  expect(first.update).toBeUndefined();
  expect(run("alpha").seriesStatus).toBe("pinned");
  const switched = run("beta");
  expect(switched.seriesStatus).toBe("restarted:route:personalProfile");
  expect(switched.systemPrompt).not.toContain("alpha");
  expect(switched.update).toBeUndefined();
  expect(run("alpha").systemPrompt).toBe(first.systemPrompt);
});

it("migrates a historical prefix once, then reuses it across builds without hiding actual changes", () => {
  const home = "/Users/fixture";
  const prompt = (build: string) =>
    `## Skills\n  <location>${root("~", build)}/skills/a/SKILL.md</location>\n  <location>${root("~", build)}/custodian-skills/b/SKILL.md</location>\n## Documentation\nDocs: ${root(home, build)}/docs`;
  using lease = retainEmbeddedSessionPromptState(sessionId);
  function turn(systemPrompt: string) {
    const result = prepareSessionSystemPrompt({
      state: lease.state,
      routeKey: "same",
      systemPrompt,
      entries: [],
    });
    result.commit();
    return result;
  }
  turn(prompt("legacy"));
  runtime = install(home, "one");
  const migrated = turn(prompt("one"));
  expect(migrated.systemPrompt).toBe(prompt("current"));
  expect(migrated.refresh).toEqual({
    reason: "runtime-path",
    changedSections: 2,
    changedChars: prompt("current").length + 2,
  });
  expect(migrated.update).toBeUndefined();
  runtime = install(home, "two");
  const next = turn(prompt("two"));
  expect(next.seriesStatus).toBe("pinned");
  expect(next.systemPrompt).toBe(migrated.systemPrompt);
  expect(next.update).toBeUndefined();
  expect(turn(prompt("two") + "\n## Extra\nChanged").update?.content).toContain("Changed");
});

it("keeps a draining Gateway on its own build even after current points at the replacement", async () => {
  const home = await fs.realpath(tempDirs.make("pep-runtime-"));
  const file = "skills/example/SKILL.md";
  for (const build of ["old", "new"]) {
    const target = path.join(root(home, build), file);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, build);
  }
  await fs.symlink("new", path.join(home, ".askpepio/runtime/current"), "dir");
  function reader(build: string) {
    runtime = install(home, build);
    return createCoreCodingTools({
      codingRoot: home,
      containmentRoot: home,
      includeBaseCodingTools: true,
      shellTools: "disabled",
      readOnly: true,
      applyPatchEnabled: false,
      applyPatchWorkspaceOnly: true,
      workspaceOnly: true,
      execDefaults: {},
      processDefaults: {},
    }).find((tool) => tool.name === "read")!;
  }
  const previous = reader("old");
  const next = reader("new");
  for (const [tool, expected] of [
    [previous, "old"],
    [next, "new"],
  ] as const) {
    const result = await tool.execute("read", { path: root("~", "current") + "/" + file });
    expect(result.content).toContainEqual(expect.objectContaining({ text: expected }));
  }
});

it("leaves non-bundled, other home and user skill paths unchanged", () => {
  const pin = install("/Users/a", "one")!;
  expect(resolveAskPepioRuntimePaths("file:///repo/dist/index.js", "/Users/a")).toBeUndefined();
  for (const file of [
    root("/Users/b", "one") + "/skills/a/SKILL.md",
    root("~", "one") + "/custom/a/SKILL.md",
    "~/.askpepio/skills/a/SKILL.md",
  ]) {
    expect(pin.project(`<location>${file}</location>`)).toBe(`<location>${file}</location>`);
  }
  expect(pin.resolveRead(root("/Users/b", "current") + "/docs/test")).toBe(
    root("/Users/b", "current") + "/docs/test",
  );
  expect(pin.resolveRead(root("~", "current") + "/docs/test")).toBe(
    root("/Users/a", "one") + "/docs/test",
  );
});
