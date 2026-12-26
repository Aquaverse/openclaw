import { expect, it, type Mock } from "vitest";
import { createDeferredCore } from "../../shared/deferred.js";
import { expireUserGitHubAccessToken } from "../../state/user-github-connections.test-support.js";
import { network, tokens } from "./users-github.test-support.js";

export function registerPersonalRecoveryTests(
  connect: () => Promise<unknown>,
  status: () => Promise<Mock>,
) {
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
