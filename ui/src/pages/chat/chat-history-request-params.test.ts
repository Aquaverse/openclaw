import { afterEach, expect, it, vi } from "vitest";
import { chatHistoryRequestParams } from "./chat-history-request-params.ts";

afterEach(() => vi.unstubAllGlobals());

it("bounds only the local desktop startup tail, preserving recovery and pagination", () => {
  const host = {
    location: { hostname: "localhost" },
    webkit: { messageHandlers: { openclawCommands: {} } },
  };
  vi.stubGlobal("window", host);
  const startup = (cursor?: string, ids?: string[]) =>
    chatHistoryRequestParams("chat.startup", "main", undefined, cursor, ids);
  expect(startup()).toMatchObject({ limit: 40, maxBytes: 131072 });
  for (const page of [
    startup("next"),
    startup(undefined, ["run"]),
    chatHistoryRequestParams("chat.history", "main", undefined),
  ]) {
    expect(page).toMatchObject({ limit: 80, maxBytes: 262144 });
  }
  host.location.hostname = "example.org";
  expect(startup().limit).toBe(80);
});
