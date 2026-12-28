// @vitest-environment node
import { expect, it } from "vitest";
import { t } from "../../i18n/index.ts";
import { buildGuardianNoticeItem } from "./chat-progress.ts";

it("projects only the exact native metadata fallback with a localized recovery action", () => {
  const message =
    "Model metadata for `future-model` not found. Defaulting to fallback metadata; this can degrade performance and cause issues.";
  const project = (text: string) =>
    buildGuardianNoticeItem({
      key: "warning",
      runId: "run",
      timestamp: 1,
      kind: "warning",
      source: "system",
      message: text,
    }).text;
  expect(project(message)).toBe(`future-model · ${t("chat.modelControls.modelsRefreshFailed")}`);
  expect(project(message + " Extra details")).toBe(message + " Extra details");
});
