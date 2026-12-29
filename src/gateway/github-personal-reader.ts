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
import type { ControlUiGitHubPreviewIdentity } from "./github-public-api.js";
import type { GatewayRequestHandlerOptions } from "./server-methods/types.js";

// Tools require an admitted chat or scheduled run. Never infer a person
// from the repository, agent, session owner, or model-supplied arguments.
export async function preparePersonalGitHubReader(
  { client, context }: GatewayRequestHandlerOptions,
  assertActive: () => void,
): Promise<ControlUiGitHubPreviewIdentity | undefined> {
  const caller = getGatewayToolCallerIdentity();
  const operator = caller?.operatorAuthority;
  const requester = operator ?? readScheduledProfileRequester(caller?.operationalRunInstance);
  if (!requester || resolveConfiguredGitHubHost(context.getRuntimeConfig()) !== "github.com") {
    return;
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
  return prepareConnectedGitHubReader(requester.profileId, context, () => {
    assertActive();
    requester.assertCurrent();
    grant?.assertCurrent();
    participant?.assertCurrent();
  });
}

/** Accept only a canonical owner from a verified operator or a personal profile action. */
export async function prepareConnectedGitHubReader(
  owner: string,
  context: GatewayRequestHandlerOptions["context"],
  assertActive: () => void,
): Promise<ControlUiGitHubPreviewIdentity | undefined> {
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
    return;
  }
  const { profileId, accountId } = initial.selection;
  await requestCurrentPersonalGitHubRefresh(owner);
  let prepared = await prepareUserGitHubConnection(owner);
  const assertSelected = () => {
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
    if (
      current.selection.accessExpiresAtMs <= Date.now() ||
      current.selection.refreshFailure === "expired"
    ) {
      throw new GitHubIdentityError("unavailable");
    }
  };
  const readToken = () =>
    preparePersonalGitHubReadToken({
      profileId,
      accountId,
      assertCurrent: assertSelected,
    });
  const token = await readToken().catch(async (error: unknown) => {
    if (!(error instanceof PersonalGitHubCredentialRejected)) {
      throw error;
    }
    assertSelected();
    const selected = prepared.read()?.selection;
    if (selected?.kind !== "connected" || selected.refreshFailure || selected.refresh) {
      throw error;
    }
    await requestCurrentPersonalGitHubRefresh(owner, {
      profileId,
      accessExpiresAtMs: selected.accessExpiresAtMs,
      assertCurrent: assertSelected,
    });
    prepared = await prepareUserGitHubConnection(owner);
    assertSelected();
    return readToken();
  });
  return {
    token,
    personalRepositoryAccess: true,
    personalLogin: initial.selection.login,
    cacheScope: JSON.stringify(["personal", owner, profileId, accountId, initial.generation]),
    assertSelected,
    revalidate: async () => assertSelected(),
  };
}
