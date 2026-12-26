import { asOptionalRecord } from "@openclaw/normalization-core/record-coerce";
import { GatewayRequestError } from "../api/gateway-connect-errors.ts";
import { formatUiError } from "../lib/format-error.ts";
import { t } from "../lib/reactive/i18n.ts";

export function linkReaderErrorMessage(error: unknown): string {
  if (
    error instanceof GatewayRequestError &&
    asOptionalRecord(error.details)?.code === "GITHUB_ITEM_UNAVAILABLE"
  ) {
    return `HTTP 404 · ${t("linkReader.openExternal", { provider: "GitHub" })}`;
  }
  // Gateway readers author actionable messages; local faults get neutral copy.
  return error instanceof GatewayRequestError
    ? formatUiError(error.message, t("linkReader.unavailable"))
    : t("linkReader.unavailable");
}
