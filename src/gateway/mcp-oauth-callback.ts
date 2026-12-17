import type { IncomingMessage, ServerResponse } from "node:http";
import { isRecord } from "@openclaw/normalization-core/record-coerce";
import {
  operatorMcpOAuthIdentity,
  requesterMcpOAuthStoreKeyPrefix,
} from "../agents/mcp-oauth-identity.js";
import { MCP_OAUTH_LINK_CALLBACK_PATH } from "../agents/mcp-oauth-link.js";
import { readMcpOAuthPendingAuthorization, readMcpOAuthStore } from "../agents/mcp-oauth-store.js";
import { completeOAuthCallback } from "../agents/mcp-oauth.js";
import { resolveMcpTransportConfig } from "../agents/mcp-transport-config.js";
import type { OpenClawConfig } from "../config/types.openclaw.js";
import { formatErrorMessage } from "../infra/errors.js";
import { OAUTH_PAGE_CSP } from "../infra/oauth-page-csp.js";
import { loadEnabledBundleMcpConfig } from "../plugins/bundle-mcp.js";
import { getGatewayPluginMetadataSnapshot } from "../plugins/current-plugin-metadata-state.js";
import { resolveOperatorMcpOAuthConnection } from "../plugins/mcp-auth-status.js";
import { renderLocalizedOAuthPage, type OAuthPage } from "../shared/oauth-page.js";
import { captureOpenClawStateWorkerContext } from "../state/openclaw-state-worker-context.js";

const MCP_OAUTH_CALLBACK_PATH = MCP_OAUTH_LINK_CALLBACK_PATH;
const MCP_OAUTH_CALLBACK_MAX_URL_BYTES = 8 * 1024;
const retry = {
  en: "Ask the bot to connect again.",
  zh: "请返回 AskPepio，在对话中重新发起连接。",
};
const connectedPage = {
  heading: { en: "You're connected.", zh: "账号已连接" },
  message: { en: "Return to the chat.", zh: "请返回 AskPepio 继续对话。" },
};
const retryPage = {
  heading: { en: "Sign-in wasn't completed.", zh: "授权未完成" },
  message: retry,
};
const expiredPage = {
  heading: { en: "This sign-in link expired or was already used.", zh: "授权链接已过期或已使用" },
  message: retry,
};

type CallbackLog = Pick<Console, "warn">;

function respondHtml(
  req: IncomingMessage,
  res: ServerResponse,
  status: number,
  page: OAuthPage,
): void {
  res.statusCode = status;
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Content-Security-Policy", OAUTH_PAGE_CSP);
  res.end(renderLocalizedOAuthPage(req.headers["accept-language"], page));
}

function isPerRequesterServer(server: Record<string, unknown>): boolean {
  const oauth = isRecord(server.oauth) ? server.oauth : undefined;
  return server.enabled !== false && server.auth === "oauth" && oauth?.identity === "per-requester";
}

/** Completes requester and shared link redirects using durable state correlation. */
export async function handleMcpOAuthCallback(
  req: IncomingMessage,
  res: ServerResponse,
  params: { config: OpenClawConfig; log: CallbackLog },
): Promise<boolean> {
  if (req.method !== "GET") {
    return false;
  }
  const rawUrl = req.url ?? "/";
  const url = new URL(rawUrl, "http://localhost");
  if (url.pathname !== MCP_OAUTH_CALLBACK_PATH) {
    return false;
  }
  const configuredServers = Object.entries(params.config.mcp?.servers ?? {})
    .toSorted(([left], [right]) => left.localeCompare(right))
    .flatMap(([serverName, rawServer]) => {
      if (!isPerRequesterServer(rawServer)) {
        return [];
      }
      const resolved = resolveMcpTransportConfig(serverName, rawServer, { logWarnings: false });
      return resolved?.kind === "http" && resolved.auth === "oauth"
        ? [{ serverName, resolved }]
        : [];
    });
  const metadata = getGatewayPluginMetadataSnapshot();
  const bundled = metadata
    ? loadEnabledBundleMcpConfig({
        cfg: params.config,
        workspaceDir: metadata.workspaceDir ?? "",
        manifestRegistry: metadata.manifestRegistry,
      }).config.mcpServers
    : {};
  const sharedServers = [
    ...new Set([...Object.keys(params.config.mcp?.servers ?? {}), ...Object.keys(bundled)]),
  ].flatMap((serverName) => {
    const connection = resolveOperatorMcpOAuthConnection({
      config: params.config,
      metadata,
      serverName,
    });
    return connection ? [{ serverName, resolved: connection.config }] : [];
  });
  if (configuredServers.length === 0 && sharedServers.length === 0) {
    return false;
  }
  if (Buffer.byteLength(rawUrl, "utf8") > MCP_OAUTH_CALLBACK_MAX_URL_BYTES) {
    respondHtml(req, res, 400, retryPage);
    return true;
  }

  const state = url.searchParams.get("state")?.trim();
  const context = captureOpenClawStateWorkerContext();
  const storeKey = state ? await readMcpOAuthPendingAuthorization(state, context) : undefined;
  const pending = storeKey ? await readMcpOAuthStore(storeKey, context) : undefined;
  if (
    !storeKey ||
    !state ||
    (URL.parse(pending?.lastAuthorizationUrl ?? "")
      ?.searchParams.get("state")
      ?.trim() || undefined) !== state
  ) {
    respondHtml(req, res, 404, expiredPage);
    return true;
  }

  const requesterServer = configuredServers.find(({ serverName, resolved }) =>
    storeKey.startsWith(requesterMcpOAuthStoreKeyPrefix(serverName, resolved.url)),
  );
  // Settings attempts stay browser-bound to /oauth/provider/callback.
  const sharedServer =
    URL.parse(pending?.redirectUrl ?? "")?.pathname === MCP_OAUTH_LINK_CALLBACK_PATH
      ? sharedServers.find(
          ({ serverName, resolved }) =>
            storeKey === operatorMcpOAuthIdentity(serverName, resolved.url).storeKey,
        )
      : undefined;
  const configuredServer = requesterServer ?? sharedServer;
  if (!configuredServer) {
    respondHtml(req, res, 404, expiredPage);
    return true;
  }
  if (url.searchParams.has("error")) {
    respondHtml(req, res, 400, retryPage);
    return true;
  }
  const code = url.searchParams.get("code")?.trim();
  if (!code || url.searchParams.getAll("iss").length > 1) {
    respondHtml(req, res, 400, retryPage);
    return true;
  }

  const iss = url.searchParams.get("iss");
  try {
    const result = await completeOAuthCallback(
      {
        storeKey,
        principal: requesterServer ? "requester" : "operator",
        serverName: configuredServer.serverName,
        serverUrl: configuredServer.resolved.url,
      },
      configuredServer.resolved,
      { code, state, ...(iss === null ? {} : { iss }) },
      undefined,
      context,
    );
    if (result === "expired") {
      respondHtml(req, res, 404, expiredPage);
      return true;
    }
    respondHtml(req, res, 200, connectedPage);
  } catch (error) {
    params.log.warn(
      `MCP OAuth callback failed for server "${configuredServer.serverName}": ${formatErrorMessage(error)}`,
    );
    respondHtml(req, res, 400, retryPage);
  }
  return true;
}
