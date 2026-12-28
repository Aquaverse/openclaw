import { expect, it, type Mock } from "vitest";
import { createDeferredCore } from "../../shared/deferred.js";
import { createOAuthRefreshError } from "../../shared/oauth-refresh-outcome.js";
import { readUserGitHubConnectionAsync as readConnection } from "../../state/user-github-connections.js";
import { expireUserGitHubAccessToken } from "../../state/user-github-connections.test-support.js";
import { network, tokens } from "./users-github.test-support.js";

export function registerPersonalRecoveryTests(
  connect: () => Promise<unknown>,
  status: () => Promise<Mock>,
  personal: () => { maintain(): Promise<void>; refresh(owner: string): Promise<void> },
  owner: () => string,
  disconnect: () => Promise<Mock>,
) {
  it("retries after a wake probe failed before dispatch, even for an early 401", async () => {
    await connect();
    const verify = network.verify.getMockImplementation()!;
    network.verify.mockImplementation((token, options) =>
      token === tokens.accessToken
        ? Promise.resolve({ status: "unavailable" })
        : verify(token, options),
    );
    network.refresh.mockRejectedValueOnce(
      createOAuthRefreshError("offline", {
        version: 1,
        phase: "before-dispatch",
        outcome: "not-attempted",
        recovery: { kind: "later", evidence: "dispatch-not-started" },
      }),
    );
    expect((await status()).mock.calls[0]?.[1]).toMatchObject({
      personal: { state: "unavailable", refreshState: "refreshing" },
    });
    await personal().maintain();
    expect((await status()).mock.calls[0]?.[1]).toMatchObject({
      personal: { state: "connected", refreshState: "available" },
    });
    expect(network.refresh).toHaveBeenCalledTimes(2);
  });

  it("marks uncertain rotation as failed across later status reads without replay", async () => {
    await connect();
    network.verify.mockResolvedValue({ status: "unavailable" });
    network.refresh.mockRejectedValueOnce(new Error("response lost"));
    for (let i = 0; i < 2; i++) {
      const result = await status();
      expect(result.mock.calls[0]?.[1]).toMatchObject({
        personal: { state: "unavailable", refreshState: "failed" },
      });
    }
    await personal().maintain();
    expect(network.refresh).toHaveBeenCalledOnce();
  });
  it("does not resurrect a disconnected selection from a late remote refresh", async () => {
    await connect();
    const { refresh, pending } = await pendingRefresh(personal(), owner());
    await disconnect();
    const generation = (await readConnection(owner()))?.generation;
    refresh.resolve({ status: "refreshed", tokens });
    await pending;
    await personal().maintain();
    expect(await readConnection(owner())).toMatchObject({
      generation,
      selection: { kind: "disconnected" },
    });
  });

  it.each(["unavailable", "unverified", "rate_limited"] as const)(
    "handles a fresh personal credential reported as %s without borrowing system credentials",
    async (failure) => {
      await connect();
      const verify = network.verify.getMockImplementation()!;
      network.verify.mockImplementation((token, options) =>
        token === tokens.accessToken
          ? Promise.resolve({ status: failure })
          : verify(token, options),
      );
      const response = await status();
      const rejected = failure === "unavailable";
      expect(network.refresh).toHaveBeenCalledTimes(rejected ? 1 : 0);
      expect(response.mock.calls[0]?.[1]).toMatchObject({
        personal: {
          state: rejected ? "connected" : "unavailable",
          account: { login: "personal-alice" },
        },
      });
    },
  );
}

export async function pendingRefresh(
  personal: { refresh: (owner: string) => Promise<void> },
  owner: string,
) {
  expireUserGitHubAccessToken(owner);
  const refresh = createDeferredCore<{ status: "refreshed"; tokens: typeof tokens }>();
  const entered = createDeferredCore();
  network.refresh.mockImplementationOnce(() => {
    entered.resolve();
    return refresh.promise;
  });
  const pending = personal.refresh(owner);
  // The worker may need more than a polling interval to acquire the profile lease.
  await Promise.race([entered.promise, pending]);
  expect(network.refresh).toHaveBeenCalledOnce();
  return { refresh, pending };
}
