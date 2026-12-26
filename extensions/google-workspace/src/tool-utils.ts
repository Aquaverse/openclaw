import { wrapExternalContent } from "openclaw/plugin-sdk/security-runtime";
import { textResult } from "openclaw/plugin-sdk/tool-results";
import type { GoogleWorkspaceConnectionView } from "./types.js";

export function workspaceStatusResult(connection?: GoogleWorkspaceConnectionView) {
  const result = connection
    ? {
        connected: !connection.refreshFailed,
        email: connection.email,
        googleAuthorized: connection.googleAuthorized,
        ...(connection.refreshFailed
          ? {
              error:
                "Google access refresh failed. Retry or reauthorize this account in Apps & connections.",
            }
          : {}),
      }
    : { connected: false };
  return textResult(JSON.stringify(result), result);
}

export function toolRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function requiredToolString(value: unknown, name: string, maxLength: number): string {
  if (typeof value !== "string" || !value.trim() || value.length > maxLength) {
    throw new Error(`${name} is required and must be no longer than ${maxLength} characters`);
  }
  return value.trim();
}

export function optionalToolString(
  value: unknown,
  name: string,
  maxLength: number,
): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  return requiredToolString(value, name, maxLength);
}

export function externalJsonResult(result: Record<string, unknown>) {
  return textResult(wrapExternalContent(JSON.stringify(result), { source: "unknown" }), result);
}

export function searchApproval(
  service: "Gmail" | "Google Drive",
  email: string,
  limit: number,
  query: string,
) {
  const at = email.lastIndexOf("@");
  const account = at > 0 ? email.slice(0, 1) + "***" + email.slice(at) : "***";
  return {
    title: "Search " + service,
    description: account + " · ≤ " + limit,
    detail: query.trim() || "*",
    severity: "info" as const,
    allowedDecisions: ["allow-once", "deny"] satisfies Array<"allow-once" | "deny">,
  };
}
