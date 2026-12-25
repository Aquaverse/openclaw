import { describe, expect, it } from "vitest";
import { readRunFailureNotice } from "./run-failure-notice.js";

describe("desktop failure detail", () => {
  const readDesktop = (message: unknown) => readRunFailureNotice(message, { audience: "desktop" });
  const message = {
    openclawRunError: {
      runId: "failed-run",
      summary: "Your request couldn't be completed.",
      desktopSummary: "OpenClaw storage is busy. Check its status before retrying.",
    },
  };

  it("retains only recognized privacy reasons when reloading history", () => {
    const cause = (category: string) =>
      readDesktop({
        openclawRunError: {
          ...message.openclawRunError,
          cause: {
            provider: "vllm",
            privacyBlock: {
              reasons: [{ source: "attachment", category, value: "PRIVATE_CANARY" }],
            },
          },
        },
      })?.cause;
    expect(cause("PHONE")).toEqual({
      provider: "vllm",
      privacyBlock: { reasons: [{ source: "attachment", category: "PHONE" }] },
    });
    expect(cause("PRIVATE_CANARY")).toEqual({ provider: "vllm" });
  });

  it("deduplicates historical reasons per source and ignores unrecognized labels", () => {
    const first = { source: "body", category: "EMAIL" };
    const second = { source: "attachment", category: "EMAIL" };
    const cause = {
      provider: "vllm",
      privacyBlock: {
        reasons: [
          first,
          first,
          { ...second, text: "PRIVATE_CANARY" },
          { source: "attachment", category: "PRIVATE_CANARY" },
        ],
      },
    };
    expect(
      readDesktop({ openclawRunError: { ...message.openclawRunError, cause } })?.cause
        ?.privacyBlock,
    ).toEqual({ reasons: [first, second] });
  });

  it.each([{ source: "body", category: "EMAIL" }, { reasons: [] }, { reasons: "invalid" }])(
    "ignores missing or invalid reason lists (%j)",
    (privacyBlock) => {
      const cause = { provider: "vllm", privacyBlock };
      expect(
        readDesktop({ openclawRunError: { ...message.openclawRunError, cause } })?.cause,
      ).toEqual({ provider: "vllm" });
    },
  );

  it("keeps the shared summary unless the desktop viewer opts in", () => {
    expect(readRunFailureNotice(message)?.summary).toBe(message.openclawRunError.summary);
    expect(readDesktop(message)?.summary).toBe(message.openclawRunError.desktopSummary);
  });

  it.each([undefined, "", "  ", 42, {}])("ignores invalid desktop detail %j", (desktopSummary) => {
    expect(
      readDesktop({ openclawRunError: { ...message.openclawRunError, desktopSummary } })?.summary,
    ).toBe(message.openclawRunError.summary);
  });

  it("does not turn an ordinary message into a failure notice", () => {
    expect(readDesktop({ content: "hello", desktopSummary: "internal detail" })).toBeUndefined();
  });
});
