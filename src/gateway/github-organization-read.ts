import { verifyGitHubCredential } from "../agents/github-oauth-client.js";
import { readNativeGitHubToken } from "../agents/github-read-identity.js";
import { logInfo } from "../logger.js";
import type { preparePersonalGitHubReader } from "./github-personal-reader.js";
import { gitHubPublicApi, type ControlUiGitHubPreviewIdentity } from "./github-public-api.js";

// Only an explicit organization denial is reusable. No response, token or error is retained.
const deniedUntil = new Map<string, number>();
const retryMs = 10 * 60_000;
type Personal = NonNullable<Awaited<ReturnType<typeof preparePersonalGitHubReader>>>;

export async function readGitHubOrganization<T>(options: {
  personal: Personal;
  owner: string;
  canUseGh: boolean;
  signal: AbortSignal;
  readPersonal: () => Promise<T>;
  readGh: (identity: ControlUiGitHubPreviewIdentity) => Promise<T>;
}): Promise<T> {
  const { personal, owner } = options;
  const key = JSON.stringify([personal.cacheScope, owner.toLowerCase()]);
  personal.assertSelected();
  if ((deniedUntil.get(key) ?? 0) <= Date.now()) {
    deniedUntil.delete(key);
    try {
      return await options.readPersonal();
    } catch (error) {
      if (!(error instanceof gitHubPublicApi.GitHubOrganizationRestriction)) {
        throw error;
      }
      personal.assertSelected();
      if (deniedUntil.size >= 256) {
        const oldest = deniedUntil.keys().next().value;
        if (oldest !== undefined) {
          deniedUntil.delete(oldest);
        }
      }
      deniedUntil.set(key, Date.now() + retryMs);
      logInfo("[github.read] personal=organization-restricted retryMs=" + retryMs);
    }
  } else {
    logInfo("[github.read] personal=organization-restricted cached=true");
  }
  const denial = new gitHubPublicApi.GitHubOrganizationRestriction();
  if (!options.canUseGh) {
    throw denial;
  }
  return options.readGh(await verifiedGhReader(personal, options.signal, denial));
}

export async function verifiedGhReader(
  personal: Pick<
    Personal,
    "assertSelected" | "personalLogin" | "personalAccountId" | "token" | "cacheScope"
  >,
  signal: AbortSignal,
  denial: Error,
): Promise<ControlUiGitHubPreviewIdentity> {
  const login = personal.personalLogin;
  if (!login || !/^[a-z0-9][a-z0-9-]{0,38}$/iu.test(login)) {
    throw denial;
  }
  const started = performance.now();
  let outcome = "unavailable";
  try {
    // Never select the default account, a caller-supplied executable or an environment token.
    personal.assertSelected();
    signal.throwIfAborted();
    const token = await readNativeGitHubToken({}, false, "github.com", login).catch(
      () => undefined,
    );
    personal.assertSelected();
    signal.throwIfAborted();
    if (!token || token === personal.token) {
      throw denial;
    }
    const verified = await verifyGitHubCredential(token, {
      apiBaseUrl: "https://api.github.com",
      assertCurrent: personal.assertSelected,
    });
    personal.assertSelected();
    signal.throwIfAborted();
    if (
      verified.status !== "available" ||
      verified.account.accountId !== personal.personalAccountId ||
      verified.account.login.toLowerCase() !== login.toLowerCase()
    ) {
      outcome = "unverified";
      throw denial;
    }
    outcome = "verified";
    return {
      token,
      personalLogin: verified.account.login,
      personalRepositoryAccess: true,
      cacheScope: JSON.stringify(["gh", personal.cacheScope]),
      assertSelected: personal.assertSelected,
      revalidate: async () => personal.assertSelected(),
    };
  } finally {
    logInfo(`[github.read] gh=${outcome} elapsedMs=${Math.round(performance.now() - started)}`);
  }
}
