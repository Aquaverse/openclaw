import { wrapExternalContent } from "openclaw/plugin-sdk/security-runtime";
import { textResult } from "openclaw/plugin-sdk/tool-results";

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
