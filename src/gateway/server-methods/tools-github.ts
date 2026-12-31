import { formatErrorMessage } from "@openclaw/normalization-core/error-coercion";
import {
  ErrorCodes,
  errorShape,
  validateToolsGitHubAuthorizeCancelParams,
  validateToolsGitHubAuthorizePollParams,
  validateToolsGitHubAuthorizeStartParams,
  validateToolsGitHubConfigureParams,
  validateToolsGitHubStatusParams,
} from "../../../packages/gateway-protocol/src/index.js";
import { allowsGitHubNativeRead } from "../../agents/github-read-policy.js";
import {
  GitHubIdentityError,
  createManagedGitHubProfileId,
  installManagedGitHubProfile,
  resolveConfiguredGitHubToolIdentity,
  resolveGitHubToolIdentityStatus,
  resolveManagedGitHubProfileDir,
} from "../../agents/github-tool-identity.js";
import {
  captureGatewayToolCallerAssertion,
  getGatewayToolCallerIdentity,
} from "../../agents/tools/gateway-caller-context.js";
import {
  attachRuntimeConfigWriteApplication,
  createRuntimeConfigWriteApplication,
} from "../../config/runtime-write-application.js";
import { logInfo, logWarn } from "../../logger.js";
import { redactToolPayloadText } from "../../logging/redact.js";
import { capturePluginLifecycleAuthority } from "../../plugins/registry-lifecycle.js";
import { getPluginRuntimeGatewayRequestScope } from "../../plugins/runtime/gateway-request-scope.js";
import { captureGatewayRootWorkAdmissionContinuationScope } from "../../process/gateway-work-admission.js";
import { getActiveSecretsRuntimeConfigSnapshot } from "../../secrets/runtime-state.js";
import { consumeGitHubSetupHandoff } from "../../secrets/store/secret-store.js";
import { getAsyncWorkSignal } from "../../shared/async-work-scope.js";
import { GitHubCliUnavailableError } from "../github-cli-preflight.js";
import { readGitHubOrganization } from "../github-organization-read.js";
import { preparePersonalGitHubReader } from "../github-personal-reader.js";
import { gitHubPublicApi, type ControlUiGitHubPreviewIdentity } from "../github-public-api.js";
import { prepareGitHubReaderIdentity } from "../github-reader-identity.js";
import { updateGitHubToolIdentityConfig } from "../github-tool-identity-config.js";
import { resolveAgentIdOrRespondError } from "./agent-id-shared.js";
import { respondError } from "./response.js";
import type { GatewayRequestHandler, GatewayRequestHandlers } from "./types.js";
import { defineValidatedGatewayHandler } from "./validation.js";

const handleGitHubRead: GatewayRequestHandler = async (options) => {
  const { params, respond, context, client, req } = options;
  const searching = req.method === "tools.github.search";
  const toolName = searching ? "github_search" : "github_read";
  const { personalOnly, ...request } = params;
  const { type: operationType, params: target } = searching
    ? ({ type: "search", params: gitHubPublicApi.parseGitHubSearchParams(request) } as const)
    : ({ type: "read", params: gitHubPublicApi.parseGitHubReadTarget(request) } as const);
  if (
    !target ||
    (personalOnly !== undefined && typeof personalOnly !== "boolean") ||
    params.agentId !== undefined ||
    params.sessionKey !== undefined ||
    (params.refresh !== undefined && typeof params.refresh !== "boolean")
  ) {
    respondError(respond, ErrorCodes.INVALID_REQUEST, `invalid ${req.method} params`);
    return;
  }
  const caller = client?.internal?.syntheticClient ? getGatewayToolCallerIdentity() : undefined;
  const assertCaller = caller && captureGatewayToolCallerAssertion();
  const assertToolAllowed = caller?.assertToolAllowed;
  const scope = getPluginRuntimeGatewayRequestScope();
  const registry = scope?.pluginRegistry;
  const record = registry?.plugins.find((plugin) => plugin.id === "github");
  const pluginCurrent =
    registry &&
    record &&
    capturePluginLifecycleAuthority(registry, record, { scopedRuntime: true });
  if (
    !caller ||
    !assertCaller ||
    !assertToolAllowed ||
    client?.internal?.pluginRuntimeOwnerId !== "github" ||
    !pluginCurrent
  ) {
    respondError(
      respond,
      ErrorCodes.INVALID_REQUEST,
      `GitHub reading requires an active ${toolName} tool invocation.`,
    );
    return;
  }
  const signals = [options.signal, getAsyncWorkSignal(), ...(caller.approvalSignals ?? [])].filter(
    (signal): signal is AbortSignal => signal !== undefined,
  );
  const signal = AbortSignal.any(signals);
  const assertActive = () => {
    assertCaller();
    assertToolAllowed(toolName);
    options.sessionMutationCommitGuard?.();
    signal.throwIfAborted();
    if (!pluginCurrent() || options.hasCurrentClientAuthority?.() === false) {
      throw new Error("GitHub read authority is no longer active.");
    }
  };
  const started = performance.now();
  let route = "unselected";
  let success = false;
  try {
    const canUseGh =
      !personalOnly &&
      allowsGitHubNativeRead(caller.operationalRunInstance) &&
      gitHubPublicApi.GITHUB_API_BASE_URL === "https://api.github.com";
    const personal = await preparePersonalGitHubReader(
      options,
      assertActive,
      canUseGh ? signal : undefined,
    );
    if (!personal && personalOnly) {
      respondError(
        respond,
        ErrorCodes.UNAVAILABLE,
        "Connect the requested Personal GitHub account first.",
        { retryable: false },
      );
      return;
    }
    if (!personal && operationType === "search" && target.assignee === "@me") {
      respondError(
        respond,
        ErrorCodes.UNAVAILABLE,
        "@me requires a connected Personal GitHub account. Use a verified login or another authorized reader.",
        { retryable: false },
      );
      return;
    }
    const { identity, assertSelected } = personal
      ? { identity: personal, assertSelected: personal.assertSelected }
      : await prepareGitHubReaderIdentity(context, caller.agentId, assertActive);
    route = personal ? "personal" : identity ? "configured" : "public";
    const read = (reader: ControlUiGitHubPreviewIdentity | undefined, refresh: boolean) =>
      operationType === "read"
        ? gitHubPublicApi.loadGitHubDetail(target, reader, undefined, refresh, {
            assertActive: assertSelected,
            signal,
          })
        : gitHubPublicApi.searchPublicGitHubItems(target, reader, undefined, {
            assertActive: assertSelected,
            signal,
          });
    const readPersonal = () =>
      read(identity, params.refresh === true).catch(async (error: unknown) => {
        if (
          !personal ||
          !(error instanceof gitHubPublicApi.ControlUiGitHubError) ||
          error.statusCode !== 401 ||
          error.upstreamStatus !== 401
        ) {
          throw error;
        }
        const token = await personal.renewRejectedRead();
        assertSelected();
        if (!token || token === personal.token) {
          throw error;
        }
        route = "personal-renewed";
        return read({ ...personal, token }, true);
      });
    if (personal?.verifiedNative) {
      route = "gh-expired-personal";
    }
    const document = personal?.verifiedNative
      ? await read(personal, true)
      : personal
        ? await readGitHubOrganization({
            personal,
            owner:
              operationType === "read" ? target.owner : (target.repository.split("/")[0] ?? ""),
            signal,
            canUseGh,
            readPersonal,
            readGh: (reader) => {
              route = "gh";
              return read(reader, true);
            },
          })
        : await readPersonal();
    assertSelected();
    success = true;
    respond(true, document, undefined);
  } catch (error) {
    const { message, ...details } =
      error instanceof GitHubIdentityError
        ? { message: error.message, retryable: error.reason !== "unavailable" }
        : gitHubPublicApi.formatControlUiGitHubPreviewError(error);
    const approvalRequired = error instanceof gitHubPublicApi.GitHubOrganizationRestriction;
    const localized =
      approvalRequired && client?.connect?.locale?.toLowerCase().startsWith("zh")
        ? "GitHub 组织限制了 OAuth App 访问（HTTP 403）。请联系组织所有者批准此应用访问该组织。重新登录无法解除限制。"
        : message;
    respondError(respond, ErrorCodes.UNAVAILABLE, localized, details);
  } finally {
    logInfo(
      `[github.read] tool=${toolName} route=${route} ok=${success} elapsedMs=${Math.round(performance.now() - started)}`,
    );
  }
};

export const toolsGitHubHandlers: GatewayRequestHandlers = {
  "tools.github.read": handleGitHubRead,
  "tools.github.search": handleGitHubRead,
  "tools.github.status": defineValidatedGatewayHandler(
    "tools.github.status",
    validateToolsGitHubStatusParams,
    async ({ params, respond, context }) => {
      const resolved = resolveAgentIdOrRespondError({
        rawAgentId: params.agentId,
        respond,
        cfg: context.getRuntimeConfig(),
      });
      if (!resolved) {
        return;
      }
      respond(
        true,
        await resolveGitHubToolIdentityStatus({
          config: resolved.cfg,
          sourceConfig: getActiveSecretsRuntimeConfigSnapshot()?.sourceConfig ?? resolved.cfg,
          agentId: resolved.agentId,
          selectedScope: params.selectedScope,
        }),
      );
    },
  ),
  "tools.github.configure": defineValidatedGatewayHandler(
    "tools.github.configure",
    validateToolsGitHubConfigureParams,
    async ({ params, respond, context }) => {
      const resolved = resolveAgentIdOrRespondError({
        rawAgentId: params.agentId,
        respond,
        cfg: context.getRuntimeConfig(),
      });
      if (!resolved) {
        return;
      }
      try {
        const previousIdentity = resolveConfiguredGitHubToolIdentity({
          config: resolved.cfg,
          agentId: resolved.agentId,
          scope: params.scope,
        });
        let nextConfig = resolved.cfg;
        // Clients re-read status for every agent that inherits this identity as soon as
        // this reply arrives; reply only after the Gateway runs on the written config.
        const application = createRuntimeConfigWriteApplication(
          captureGatewayRootWorkAdmissionContinuationScope()?.run,
        );
        const writeOptions = attachRuntimeConfigWriteApplication({}, application);
        if (params.mode === "inherit") {
          nextConfig = await updateGitHubToolIdentityConfig({
            scope: params.scope,
            agentId: resolved.agentId,
            expectedIdentity: previousIdentity ?? null,
            writeOptions,
          });
        } else {
          const gitAuthor = params.gitAuthor
            ? {
                ...(params.gitAuthor.name !== undefined
                  ? { name: params.gitAuthor.name.trim() }
                  : {}),
                ...(params.gitAuthor.email !== undefined
                  ? { email: params.gitAuthor.email.trim() }
                  : {}),
              }
            : undefined;
          const token = await consumeGitHubSetupHandoff({ name: params.secretName });
          if (!token) {
            throw new Error("temporary GitHub credential is unavailable");
          }
          const profileId = createManagedGitHubProfileId();
          const profileDir = resolveManagedGitHubProfileDir({
            agentId: resolved.agentId,
            scope: params.scope,
            profileId,
          });
          await installManagedGitHubProfile({
            profileDir,
            token,
            commitConfig: async (account) => {
              const identity = {
                profileId,
                gitAuthor: gitAuthor ?? {
                  name: account.login,
                  email: `${account.accountId}+${account.login}@users.noreply.github.com`,
                },
              };
              nextConfig = await updateGitHubToolIdentityConfig({
                scope: params.scope,
                agentId: resolved.agentId,
                identity,
                expectedIdentity: previousIdentity ?? null,
                writeOptions,
              });
            },
          });
        }
        const applied = application.claimed ? await application.result : "applied";
        if (applied !== "applied" && applied !== "applied-restart-required") {
          // The identity is saved; new replies pick it up once the Gateway applies it.
          logWarn(
            `tools-github: saved GitHub identity was not applied immediately (${typeof applied === "string" ? applied : applied.status})`,
          );
        }
        if (previousIdentity?.kind === "oauth") {
          await context.githubOAuthService?.retireProfileAsync(previousIdentity.profileId);
        }
        respond(
          true,
          await resolveGitHubToolIdentityStatus({
            config: nextConfig,
            agentId: resolved.agentId,
            selectedScope: params.scope,
          }),
        );
      } catch (error) {
        // Credential setup causes must be safe even in raw file logs.
        logWarn(
          `tools-github: GitHub identity setup failed: ${formatErrorMessage(error, { redact: redactToolPayloadText })}`,
        );
        respondError(respond, ErrorCodes.UNAVAILABLE, "GitHub identity setup failed");
      }
    },
  ),
  "tools.github.authorize.start": defineValidatedGatewayHandler(
    "tools.github.authorize.start",
    validateToolsGitHubAuthorizeStartParams,
    async ({ params, respond, context }) => {
      const resolved = resolveAgentIdOrRespondError({
        rawAgentId: params.agentId,
        respond,
        cfg: context.getRuntimeConfig(),
      });
      if (!resolved) {
        return;
      }
      try {
        const service = context.githubOAuthService;
        if (!service) {
          throw new Error("GitHub authorization lifecycle is unavailable.");
        }
        respond(
          true,
          await service.startAuthorization({ scope: params.scope, agentId: resolved.agentId }),
        );
      } catch (error) {
        respondError(
          respond,
          ErrorCodes.UNAVAILABLE,
          error instanceof GitHubCliUnavailableError
            ? error.message
            : "GitHub authorization could not start",
        );
      }
    },
  ),
  "tools.github.authorize.poll": defineValidatedGatewayHandler(
    "tools.github.authorize.poll",
    validateToolsGitHubAuthorizePollParams,
    async ({ params, respond, context }) => {
      const service = context.githubOAuthService;
      if (!service) {
        throw new Error("GitHub authorization lifecycle is unavailable.");
      }
      respond(true, await service.pollAuthorization(params.requestId));
    },
    () => errorShape(ErrorCodes.UNAVAILABLE, "GitHub authorization polling failed"),
  ),
  "tools.github.authorize.cancel": defineValidatedGatewayHandler(
    "tools.github.authorize.cancel",
    validateToolsGitHubAuthorizeCancelParams,
    async ({ params, respond, context }) => {
      const service = context.githubOAuthService;
      if (!service) {
        respondError(
          respond,
          ErrorCodes.UNAVAILABLE,
          "GitHub authorization lifecycle is unavailable",
        );
        return;
      }
      respond(true, { cancelled: await service.cancelAuthorizationAsync(params.requestId) });
    },
  ),
};
