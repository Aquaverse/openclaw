import { registerSingleProviderPlugin } from "openclaw/plugin-sdk/plugin-test-runtime";
import { expect, it, vi } from "vitest";

const loaded = vi.hoisted(() => vi.fn());
vi.mock("./stream.js", async (original) => {
  loaded();
  return original<typeof import("./stream.js")>();
});

it("registers Grok search and model hooks without importing the inference runtime", async () => {
  const { default: plugin } = await import("./index.js");
  const provider = await registerSingleProviderPlugin(plugin);
  expect(provider.wrapStreamFn).toBeTypeOf("function");
  expect(provider.wrapSimpleCompletionStreamFn).toBeTypeOf("function");
  expect(loaded).not.toHaveBeenCalled();
});
