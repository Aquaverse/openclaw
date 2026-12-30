import { afterEach, expect, it, vi } from "vitest";
import { commandResult } from "../agents/github-identity.test-support.js";
import { bindGitHubReadPolicy, allowsGitHubNativeRead } from "../agents/github-read-policy.js";
import { createOperationalRunInstanceRef } from "../agents/operational-run-instance.js";
import { readGitHubOrganization } from "./github-organization-read.js";
import { gitHubPublicApi } from "./github-public-api.js";

const run = vi.hoisted(() => vi.fn());
// mock-isolation: no live keychain or GitHub calls.
vi.mock("../process/exec.js", async (original) => ({
  ...(await original<typeof import("../process/exec.js")>()),
  runCommandBuffered: run,
}));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  run.mockReset();
});

function request(scope: string) {
  return {
    personal: {
      personalAccountId: 42,
      personalLogin: "alice",
      token: "fixture-oauth",
      cacheScope: scope,
      assertSelected: vi.fn(),
      revalidate: async () => {},
      renewRejectedRead: async () => undefined,
    },
    owner: "team",
    signal: new AbortController().signal,
    canUseGh: true,
    readPersonal: vi.fn(async (): Promise<string> => {
      throw new gitHubPublicApi.GitHubOrganizationRestriction();
    }),
    readGh: vi.fn(async () => "issues"),
  };
}

it("shares denial across reads in one organization, isolates owners and rechecks after approval", async () => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now());
  const options = request("one");
  run.mockImplementation(() => commandResult("fixture-gh-one"));
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ id: 42, login: "Alice" })),
  );
  await expect(readGitHubOrganization(options)).resolves.toBe("issues");
  expect(options.readGh).toHaveBeenCalledWith(
    expect.objectContaining({
      token: "fixture-gh-one",
      personalLogin: "Alice",
      personalRepositoryAccess: true,
    }),
  );
  await expect(readGitHubOrganization({ ...options, owner: "TEAM" })).resolves.toBe("issues");
  expect(options.readPersonal).toHaveBeenCalledOnce();
  await expect(readGitHubOrganization({ ...options, canUseGh: false })).rejects.toThrow(
    "organization owner",
  );
  expect(run).toHaveBeenCalledTimes(2);
  const second = request("two");
  second.readPersonal.mockResolvedValue("other");
  await expect(readGitHubOrganization(second)).resolves.toBe("other");
  options.readPersonal.mockResolvedValue("personal");
  await expect(readGitHubOrganization({ ...options, owner: "elsewhere" })).resolves.toBe(
    "personal",
  );
  clock.mockReturnValue(Date.now() + 601_000);
  await expect(readGitHubOrganization(options)).resolves.toBe("personal");
  expect(run).toHaveBeenCalledTimes(2);
});

it("never reads with a mismatched account, missing CLI or revoked selection", async () => {
  const options = request("mismatch");
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ id: 88, login: "alice" })),
  );
  run
    .mockResolvedValueOnce(commandResult("fixture-wrong"))
    .mockResolvedValueOnce(commandResult("", 1));
  await expect(readGitHubOrganization(options)).rejects.toThrow("organization owner");
  await expect(readGitHubOrganization(options)).rejects.toThrow("organization owner");
  run.mockImplementationOnce(() => {
    options.personal.assertSelected.mockImplementation(() => {
      throw new Error("changed");
    });
    return commandResult("fixture-other");
  });
  await expect(readGitHubOrganization(options)).rejects.toThrow("changed");
  expect(options.readGh).not.toHaveBeenCalled();
});

it("does not reroute an ordinary 403 or suppress a subsequent read", async () => {
  const options = request("ordinary");
  options.readPersonal
    .mockRejectedValueOnce(new gitHubPublicApi.ControlUiGitHubError(403, "forbidden"))
    .mockResolvedValue("ok");
  await expect(readGitHubOrganization(options)).rejects.toThrow("forbidden");
  await expect(readGitHubOrganization(options)).resolves.toBe("ok");
  expect(run).not.toHaveBeenCalled();
});

it.each([
  "只使用 github_read 和 github_search",
  "禁止使用 gh",
  "请仅通过 Personal 查询",
  "use only github_read",
  "do not use gh",
  "GitHub Personal only",
])("honors %s without probing gh", async (goal) => {
  const instance = createOperationalRunInstanceRef("example");
  bindGitHubReadPolicy(instance, goal, true);
  const options = request(goal);
  options.canUseGh = allowsGitHubNativeRead(instance);
  await expect(readGitHubOrganization(options)).rejects.toThrow("organization owner");
  expect(run).not.toHaveBeenCalled();
  bindGitHubReadPolicy(instance, "检查 GitHub 的待办", true);
  expect(allowsGitHubNativeRead(instance)).toBe(true);
  expect(allowsGitHubNativeRead(createOperationalRunInstanceRef("example"))).toBe(false);
});
