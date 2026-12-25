import { asOptionalRecord } from "@openclaw/normalization-core/record-coerce";
import { expect, it } from "vitest";
import { closeProvider, listenProvider } from "./gateway-provider-fixture.test-support.js";
import {
  createProductState,
  productModelConfig,
  productProvider,
} from "./server.chat-product.test-support.js";
import {
  connectGatewayClient,
  disconnectGatewayClient,
  startGatewayWithClient,
} from "./test-helpers.e2e.js";
import { buildMockOpenAiResponsesProvider } from "./test-openai-responses-model.js";

it("keeps an opted-in chat's replacements on the sending connection and out of history", async () => {
  await using cleanup = new AsyncDisposableStack();
  const state = await createProductState("private-replacements");
  cleanup.defer(() => state.cleanup());
  const notice = {
    replacements: [
      {
        source: "body",
        type: "EMAIL",
        original: "reader@example.org",
        surrogate: "alias@example.org",
      },
      {
        source: "attachment",
        type: "EMAIL",
        original: "file@example.org",
        surrogate: "other-file@example.org",
      },
    ],
  };
  const requests: string[] = [];
  const errors: unknown[] = [];
  const server = productProvider(errors, (body, response) => {
    requests.push(body);
    const chunk = {
      id: "reply",
      object: "chat.completion.chunk",
      model: "private",
      choices: [
        { index: 0, delta: { role: "assistant", content: "Seven items" }, finish_reason: "stop" },
      ],
      privacy_notice: notice,
    };
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end("data: " + JSON.stringify(chunk) + "\n\ndata: [DONE]\n\n");
  });
  cleanup.defer(() => closeProvider(server));
  const provider = buildMockOpenAiResponsesProvider(await listenProvider(server), "private");
  provider.config.api = "openai-completions";
  provider.config.models[0].api = "openai-completions";
  provider.config.models[0].params = { supportsPiiReplace: true };
  const model = productModelConfig(state.workspaceDir, provider);
  const token = "private-turn-test";
  const scopes = ["operator.admin", "operator.read", "operator.write"];
  const frames: unknown[] = [];
  const other: unknown[] = [];
  const finals: unknown[] = [];
  const gateway = await startGatewayWithClient({
    cfg: {
      cron: { enabled: false },
      agents: { defaults: model.defaults },
      models: model.models,
      plugins: { slots: { memory: "none" } },
      tools: { profile: "minimal" },
      gateway: { auth: { mode: "token", token } },
    },
    configPath: state.configPath,
    token,
    scopes,
    onEvent(event) {
      if (event.event === "chat.privacy") {
        frames.push(event.payload);
      }
      if (event.event === "chat" && asOptionalRecord(event.payload)?.state === "final") {
        finals.push(event.payload);
      }
    },
  });
  cleanup.defer(async () => {
    await disconnectGatewayClient(gateway.client);
    await gateway.server.close({ reason: "test complete" });
  });
  const observer = await connectGatewayClient({
    url: "ws://127.0.0.1:" + gateway.port,
    token,
    scopes,
    onEvent(event) {
      if (event.event === "chat.privacy") {
        other.push(event.payload);
      }
    },
  });
  cleanup.defer(() => disconnectGatewayClient(observer));
  const sessionKey = "agent:main:private-replacements";
  await gateway.client.request("sessions.patch", {
    key: sessionKey,
    piiReplace: true,
    piiShowReplacements: true,
  });
  await observer.request("sessions.messages.subscribe", { key: sessionKey });
  await gateway.client.request("sessions.messages.subscribe", { key: sessionKey });
  await gateway.client.request("chat.send", {
    sessionKey,
    message: "Count these items.",
    idempotencyKey: "private-turn",
  });
  await expect.poll(() => finals.length, { timeout: 15000 }).toBe(1);
  expect(errors).toEqual([]);
  expect(requests.some((body) => body.includes('"pii_show_replacements":true'))).toBe(true);
  expect(frames).toMatchObject([{ runId: "private-turn", sessionKey, notice }]);
  expect(other).toEqual([]);
  expect(JSON.stringify(finals)).not.toContain("reader@example.org");
  const history = await gateway.client.request("chat.history", { sessionKey });
  expect(JSON.stringify(history)).toContain("Seven items");
  expect(JSON.stringify(history)).not.toContain("reader@example.org");
  expect(JSON.stringify(history)).not.toContain("file@example.org");
  await gateway.client.request("sessions.patch", { key: sessionKey, piiShowReplacements: false });
  await gateway.client.request("chat.send", {
    sessionKey,
    message: "Count again.",
    idempotencyKey: "hidden-turn",
  });
  await expect.poll(() => finals.length, { timeout: 15000 }).toBe(2);
  expect(requests.at(-1)).not.toContain("pii_show_replacements");
  expect(requests.at(-1)).not.toContain("reader@example.org");
  expect(frames).toHaveLength(1);
  expect(other).toEqual([]);
});
