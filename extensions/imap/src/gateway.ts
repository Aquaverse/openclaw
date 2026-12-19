import type { OpenClawPluginApi } from "openclaw/plugin-sdk/plugin-entry";
import { asOptionalRecord } from "openclaw/plugin-sdk/string-coerce-runtime";
import { resolveImapConfig } from "./config.js";
import { testEmailConnection } from "./mail-client.js";

function assertCurrent(options: {
  signal?: AbortSignal;
  client?: { invalidated?: boolean } | null;
  hasCurrentClientAuthority?: () => boolean;
  sessionMutationCommitGuard?: () => void;
  sessionMutationAuthorization?: { assertCurrent: () => void };
}) {
  options.signal?.throwIfAborted();
  if (options.client?.invalidated || options.hasCurrentClientAuthority?.() === false) {
    throw new Error("Gateway requester authority changed");
  }
  options.sessionMutationCommitGuard?.();
  options.sessionMutationAuthorization?.assertCurrent();
}

export function registerEmailGatewayMethods(
  api: OpenClawPluginApi,
  currentConfig: () => ReturnType<typeof resolveImapConfig>,
) {
  api.registerGatewayMethod(
    "email.testConnection",
    async (options) => {
      const input = asOptionalRecord(options.params.account);
      const accountId =
        typeof options.params.accountId === "string" ? options.params.accountId : "";
      const savedPassword = accountId ? currentConfig().accounts[accountId]?.password : undefined;
      const password = typeof input?.password === "string" ? input.password : savedPassword;
      if (!input || typeof password !== "string") {
        throw new Error("Email account settings and password are required");
      }
      const account = resolveImapConfig({
        accounts: { test: { ...input, password } },
      }).accounts.test;
      if (!account) {
        throw new Error("Email account settings are unavailable");
      }
      assertCurrent(options);
      const protocol = options.params.protocol;
      if (protocol !== undefined && protocol !== "imap" && protocol !== "smtp") {
        throw new Error("Unknown email test protocol");
      }
      const result = protocol
        ? await testEmailConnection(account, protocol)
        : await testEmailConnection(account);
      assertCurrent(options);
      options.respond(true, result);
    },
    { scope: "operator.admin", profileAccess: "required" },
  );
}
