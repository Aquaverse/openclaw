import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import type { ClientRuleset } from "../shared/askpepio-client-rules.js";

const rules: ClientRuleset = {
  schema_version: 1,
  policy_version: 7,
  categories: ["EMAIL", "SECRET"],
  identifiers: [{ prefix: "EMP-", digits: 4 }],
  keywords: [{ term: "星辰计划", match: "standard" }],
};

it("enforces workspace blocks on assembled request fields even with replacement disabled", async () => {
  const state = await mkdtemp(path.join(os.tmpdir(), "askpepio-block-"));
  const accounts = "https://accounts.example.test";
  const user = randomUUID();
  const proof = randomBytes(32).toString("hex");
  const fetch = vi.fn(async () => Response.json(rules));
  vi.stubGlobal("fetch", fetch);
  vi.stubEnv("OPENCLAW_STATE_DIR", state);
  vi.stubEnv("ASK_PEPIO_ACCOUNTS_BASE_URL", accounts);
  try {
    await mkdir(path.join(state, "desktop-account"));
    await writeFile(
      path.join(state, "desktop-account/browser-owner"),
      [user, randomBytes(32).toString("hex"), "example@example.org", accounts, "", "", proof].join(
        "\n",
      ),
    );
    const { checkWorkspacePayload } = await import("./block-payload.js");
    const check = (message: unknown) =>
      checkWorkspacePayload({ metadata: { pii_replace: false }, messages: [message] }, "main");
    for (const message of [
      { role: "tool", content: "result EMP-0123" },
      { role: "system", content: "contact qa@example.org" },
      { role: "user", content: [{ text: "星辰" }, { text: " 计划" }] },
      { role: "user", content: [{ file: { filename: "EMP-2050.txt" } }] },
      { role: "assistant", tool_calls: [{ function: { arguments: '{"code":"EMP-\\u0031123"}' } }] },
      { role: "assistant", tool_calls: [{ function: { arguments: '{"password":"<example>"}' } }] },
    ]) {
      await expect(check(message)).rejects.toThrow(/^403 privacy_blocked$/);
    }
    await expect(
      checkWorkspacePayload({ tools: [{ function: { description: "星辰计划" } }] }, "main"),
    ).rejects.toThrow(/^403 privacy_blocked$/);
    await expect(check({ role: "user", content: "hello" })).resolves.toBeUndefined();
    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      new URL("/v1/gateway/privacy/ruleset?agent_id=main", accounts),
      expect.objectContaining({ headers: { Authorization: `Privacy ${user}:${proof}` } }),
    );
  } finally {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    await rm(state, { recursive: true, force: true });
  }
});
