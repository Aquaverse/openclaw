import { assertAdmittedRunOperatorAuthority } from "../agents/admitted-run-context.js";
import { resolveConfiguredGitHubHost } from "../agents/github-host.js";
import {
  GitHubIdentityError,
  PersonalGitHubCredentialRejected,
  preparePersonalGitHubReadToken,
} from "../agents/github-tool-identity.js";
import {
  getGatewayToolCallerIdentity,
  resolveGatewayPersonalToolParticipant,
} from "../agents/tools/gateway-caller-context.js";
import { readScheduledProfileRequester } from "../cron/execution-context-registry.js";
import { prepareUserGitHubConnection } from "../state/user-github-connections.js";
import { requestCurrentPersonalGitHubRefresh } from "./github-oauth-lifecycle.js";
import { verifiedGhReader } from "./github-organization-read.js";
import type { ControlUiGitHubPreviewIdentity } from "./github-public-api.js";
import type { GatewayRequestHandlerOptions } from "./server-methods/types.js";

type PersonalReader = ControlUiGitHubPreviewIdentity & {
  personalAccountId: number;
  verifiedNative?: true;
  renewRejectedRead: () => Promise<string | undefined>;
};

// Tools require an admitted chat or scheduled run. Never infer a person
// from the repository, agent, session owner, or model-supplied arguments.
export async function preparePersonalGitHubReader(
  { client, context }: GatewayRequestHandlerOptions,
  assertActive: () => void,
  nativeFallbackSignal?: AbortSignal,
): Promise<PersonalReader | undefined> {
  const caller = getGatewayToolCallerIdentity();
  const operator = caller?.operatorAuthority;
  const requester = operator ?? readScheduledProfileRequester(caller?.operationalRunInstance);
  if (!requester || resolveConfiguredGitHubHost(context.getRuntimeConfig()) !== "github.com") {
    return undefined;
  }
  const grant = client?.internal?.operatorRunAuthority;
  const participant = resolveGatewayPersonalToolParticipant(
    client?.internal?.agentRuntimeIdentity,
    { requireSingleParticipant: true },
  );
  if (
    (grant && grant.profileId !== requester.profileId) ||
    (participant && participant.profileId !== requester.profileId)
  ) {
    throw new GitHubIdentityError("changed");
  }
  if (operator) {
    assertAdmittedRunOperatorAuthority(operator);
  }
  if (grant) {
    assertAdmittedRunOperatorAuthority(grant);
  }
  return prepareConnectedGitHubReader(
    requester.profileId,
    context,
    () => {
      assertActive();
      requester.assertCurrent();
      grant?.assertCurrent();
      participant?.assertCurrent();
    },
    nativeFallbackSignal,
  );
}

/** Accept only a canonical owner from a verified operator or a personal profile action. */
export async function prepareConnectedGitHubReader(
  owner: string,
  context: GatewayRequestHandlerOptions["context"],
  assertActive: () => void,
  nativeFallbackSignal?: AbortSignal,
): Promise<PersonalReader | undefined> {
  const assertOwner = () => {
    assertActive();
    if (resolveConfiguredGitHubHost(context.getRuntimeConfig()) !== "github.com") {
      throw new GitHubIdentityError("changed");
    }
  };
  assertOwner();
  const initial = (await prepareUserGitHubConnection(owner)).read();
  assertOwner();
  if (initial?.selection.kind !== "connected") {
    return undefined;
  }
  const { profileId, accountId } = initial.selection;
  await requestCurrentPersonalGitHubRefresh(owner);
  let prepared = await prepareUserGitHubConnection(owner);
  const assertAccount = () => {
    assertOwner();
    const current = prepared.read();
    if (
      current?.generation !== initial.generation ||
      current.selection.kind !== "connected" ||
      current.selection.profileId !== profileId ||
      current.selection.accountId !== accountId
    ) {
      throw new GitHubIdentityError("changed");
    }
    return current.selection;
  };
  const assertSelected = () => {
    const selection = assertAccount();
    if (selection.accessExpiresAtMs <= Date.now() || selection.refreshFailure === "expired") {
      throw new GitHubIdentityError("unavailable");
    }
  };
  const readToken = () =>
    preparePersonalGitHubReadToken({
      profileId,
      accountId,
      assertCurrent: assertSelected,
    });
  const selection = assertAccount();
  const cacheScope = JSON.stringify(["personal", owner, profileId, accountId, initial.generation]);
  if (nativeFallbackSignal && selection.accessExpiresAtMs <= Date.now()) {
    // Only tool calls with explicit native-read eligibility may use this route.
    // A disconnected or replaced selection never reaches the local credential lookup.
    const native = await verifiedGhReader(
      {
        personalAccountId: accountId,
        personalLogin: selection.login,
        token: undefined,
        cacheScope,
        assertSelected: assertAccount,
      },
      nativeFallbackSignal,
      new GitHubIdentityError("unavailable"),
    );
    return {
      ...native,
      personalAccountId: accountId,
      verifiedNative: true,
      renewRejectedRead: async () => undefined,
    };
  }
  assertSelected();
  // A successful /user probe can race token rotation before a repository read.
  // Bind rejection to the original expiry, never rotate a newer credential.
  let attempted = false;
  const renewRejectedRead = async () => {
    assertSelected();
    if (attempted || selection.refreshFailure || selection.refresh) {
      return undefined;
    }
    attempted = true;
    await requestCurrentPersonalGitHubRefresh(owner, {
      profileId,
      accessExpiresAtMs: selection.accessExpiresAtMs,
      assertCurrent: assertSelected,
    });
    prepared = await prepareUserGitHubConnection(owner);
    assertSelected();
    return readToken();
  };
  const token = await readToken().catch(async (error: unknown) => {
    if (error instanceof PersonalGitHubCredentialRejected) {
      const replacement = await renewRejectedRead();
      if (replacement) {
        return replacement;
      }
    }
    throw error;
  });
  return {
    token,
    renewRejectedRead,
    personalRepositoryAccess: true,
    personalLogin: initial.selection.login,
    personalAccountId: accountId,
    cacheScope,
    assertSelected,
    revalidate: async () => assertSelected(),
  };
}
