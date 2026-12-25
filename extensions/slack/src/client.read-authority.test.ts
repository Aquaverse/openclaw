import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveSlackWebClientOptions } from "./client-options.js";
import { createSlackReadClient, createSlackLookupClient } from "./client.js";

const systemProxy = vi.hoisted(() => vi.fn());
const retry = vi.hoisted(() => vi.fn());
vi.mock("openclaw/plugin-sdk/runtime-fetch", async (original) => ({
  ...(await original<typeof import("openclaw/plugin-sdk/runtime-fetch")>()),
  fetchWithRuntimeDispatcher: retry,
}));
const scope = vi.hoisted(() => ({ current: undefined as (() => void) | undefined }));
vi.mock("openclaw/plugin-sdk/fetch-runtime", async (original) => ({
  ...(await original<typeof import("openclaw/plugin-sdk/fetch-runtime")>()),
  captureChannelReadAuthority: () => scope.current,
  resolveSystemReadProxy: systemProxy,
  createHttp1ProxyAgent: () => ({ close: async () => {} }),
}));
afterEach(() => {
  scope.current = undefined;
});

function authority() {
  let active = true;
  return {
    assert: () => {
      if (!active) {
        throw new Error("read authority revoked");
      }
    },
    revoke: () => {
      active = false;
    },
  };
}

describe("Slack read request authority", () => {
  it("fences the real SDK retry even after the ambient scope changes", async () => {
    const reader = authority();
    const fetch = vi.fn(async () => {
      reader.revoke();
      scope.current = undefined;
      return Response.json({ ok: false }, { status: 500 });
    });
    scope.current = reader.assert;
    const client = createSlackReadClient("synthetic-token", {
      fetch,
      slackApiUrl: "https://slack.invalid/api/",
      retryConfig: { retries: 1, minTimeout: 1, maxTimeout: 1 },
    });
    await expect(client.conversations.history({ channel: "CEXAMPLE" })).rejects.toThrow(
      "read authority revoked",
    );
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("fences channel lookup clients before transport", async () => {
    const reader = authority();
    const fetch = vi.fn();
    scope.current = reader.assert;
    const client = createSlackLookupClient("synthetic-token", {
      fetch,
      slackApiUrl: "https://slack.invalid/api/",
    });
    scope.current = undefined;
    reader.revoke();
    await expect(client.conversations.info({ channel: "CEXAMPLE" })).rejects.toThrow(
      "read authority revoked",
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  it("honors the invocation scope when reusing an unscoped fetch", async () => {
    const fetch = vi.fn();
    const options = resolveSlackWebClientOptions({ fetch });
    const reader = authority();
    scope.current = reader.assert;
    reader.revoke();
    await expect(
      options.fetch?.("https://slack.invalid/api/conversations.history"),
    ).rejects.toThrow("read authority revoked");
    expect(fetch).not.toHaveBeenCalled();
  });
});

it("retries a Slack history read via the system proxy but never replays a write", async () => {
  for (const key of [
    "https_proxy",
    "http_proxy",
    "all_proxy",
    "HTTPS_PROXY",
    "HTTP_PROXY",
    "ALL_PROXY",
    "SLACK_API_URL",
  ]) {
    vi.stubEnv(key, "");
  }
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("ECONNRESET")));
  try {
    systemProxy.mockResolvedValue("http://127.0.0.1:8118");
    retry.mockResolvedValue(Response.json({ ok: true }));
    const { fetch: read } = resolveSlackWebClientOptions();
    const init = { method: "POST", body: "channel=CEXAMPLE" };
    await expect(
      read?.("https://slack.com/api/conversations.history", init),
    ).resolves.toMatchObject({ ok: true });
    await expect(read?.("https://slack.com/api/chat.postMessage", init)).rejects.toThrow(
      "ECONNRESET",
    );
    expect(retry).toHaveBeenCalledTimes(1);
    expect(systemProxy).toHaveBeenCalledTimes(1);
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});
