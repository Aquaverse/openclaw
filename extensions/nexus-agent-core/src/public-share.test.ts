import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createTestPluginApi } from "openclaw/plugin-sdk/plugin-test-api";
import { expect, it, vi } from "vitest";
import type { OpenClawPluginApi } from "../api.js";
import { sha256Hex } from "./canonical.js";
import { registerPublicShare } from "./public-share-tool.js";
import { sessionShares, shareSession, shareRequest, shareVaultFile } from "./public-share.js";

it("requires one approval per publication and permits only the assigned live job to update", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "share-test-"));
  const account = path.join(dir, "desktop-account");
  mkdirSync(account);
  const owner = path.join(account, "browser-owner");
  const binding = [
    randomUUID(),
    "b".repeat(64),
    "a@example.org",
    "https://example.org",
    "a".repeat(64),
  ].join("\n");
  writeFileSync(owner, binding);
  vi.stubEnv("OPENCLAW_STATE_DIR", dir);
  const id = randomUUID(),
    jobId = randomUUID(),
    route = "/share/" + "z".repeat(43);
  const row = { id, jobId, path: route, name: "report.html", source: "chat:report" };
  const fetcher = vi.fn(async (_url: string, init: RequestInit) =>
    Response.json(init.method === "GET" ? [row] : row),
  );
  vi.stubGlobal("fetch", fetcher);
  try {
    const session = shareSession();
    assert(session);
    const registerTool = vi.fn<OpenClawPluginApi["registerTool"]>();
    const api = createTestPluginApi({ registerTool });
    const on = vi.spyOn(api, "on");
    const vault = {
      principal: { ownerId: "local" },
      service: {
        read: vi.fn(async () => {
          throw new Error("duplicate publication read bytes");
        }),
      },
      getFile: async () => ({
        displayName: "file.txt",
        updatedAt: 123,
        state: "active" as const,
        sensitivity: "normal" as const,
        contentHash: sha256Hex("ok"),
        source: "chat" as const,
        sourceRef: "agent:main:main#upload",
      }),
    };
    registerPublicShare(api, vault);
    const factory = registerTool.mock.calls[0]?.[0];
    assert(typeof factory === "function");
    const runId = "test-run",
      toolName = "nexus_public_share",
      toolCallId = "call";
    const tool = factory({ runId, sessionKey: "agent:main:main" });
    assert(tool && !Array.isArray(tool));
    const params = { action: "publish", filename: "report.html", content: "hello", jobId };
    await expect(tool.execute(toolCallId, params)).rejects.toThrow("approval");
    const hook = on.mock.calls[0]?.[1];
    assert(hook);
    const result = await Reflect.apply(hook, null, [
      { toolName, toolCallId, params },
      { runId, toolName },
    ]);
    expect(result.requireApproval.allowedDecisions).toEqual(["allow-once", "deny"]);
    result.requireApproval.onResolution("allow-once");
    await expect(tool.execute(toolCallId, { ...params, content: "changed" })).rejects.toThrow(
      "approval",
    );
    const answer = await tool.execute(toolCallId, params);
    expect(answer.details).toMatchObject({ share: { url: "https://example.org" + route } });
    await expect(tool.execute(toolCallId, params)).rejects.toThrow("approval");
    row.source = new Headers(fetcher.mock.calls.at(-1)?.[1].headers).get("X-Share-Source") ?? "";
    result.requireApproval.onResolution("allow-once");
    await expect(tool.execute(toolCallId, params)).resolves.toMatchObject({
      details: { share: { url: "https://example.org" + route } },
    });
    expect(fetcher.mock.calls.filter(([, init]) => init.method === "POST")).toHaveLength(1);
    expect((await sessionShares(session, "agent:main:main", vault)).items).toHaveLength(1);
    expect((await sessionShares(session, "agent:main:other", vault)).items).toEqual([]);
    const update = { action: "scheduled_update", shareId: id, content: "new" };
    await expect(tool.execute("fake", update)).rejects.toThrow("automation");
    const assertCurrent = vi.fn();
    for (const job of [randomUUID(), jobId]) {
      const cron = factory({
        runId,
        toolBindings: { activeAutomation: { jobId: job, assertCurrent } },
      });
      assert(cron && !Array.isArray(cron));
      await expect(cron.execute("cron", params)).rejects.toThrow("approval");
      if (job !== jobId) {
        await expect(cron.execute("cron", update)).rejects.toThrow("authorized");
      } else {
        await cron.execute("cron", update);
      }
    }
    expect(fetcher.mock.calls.map(([, init]) => init.method)).toEqual([
      "GET",
      "POST",
      "GET",
      "GET",
      "GET",
      "GET",
      "GET",
      "PUT",
    ]);
    expect(fetcher.mock.calls.at(-1)?.[1].headers).toMatchObject({ "X-Share-Job": jobId });
    const file = {
      outcome: "ok" as const,
      displayName: "file.txt",
      sensitivity: "normal" as const,
      contentHash: sha256Hex("ok"),
      size: 2,
      bytes: Buffer.from("ok"),
      mime: "text/plain",
      eof: true,
    };
    const opts = {
      action: "publish",
      name: file.displayName,
      contentHash: file.contentHash,
      shareId: null,
    };
    const principal = { ownerId: "local" };
    await shareVaultFile({ read: async () => file }, principal, "VF1", opts);
    expect(fetcher.mock.calls.at(-1)?.[1].headers).toMatchObject({ "X-Share-Source": "vault:VF1" });
    await expect(
      shareVaultFile(
        { read: async () => ({ ...file, sensitivity: "sensitive" }) },
        principal,
        "VF1",
        opts,
      ),
    ).rejects.toThrow("sensitive");
    row.source = "vault:VF1";
    const fileParams = {
      action: "publish_file",
      fileId: "VF1",
      filename: "file.txt",
      updatedAt: 123,
    };
    const approval = await Reflect.apply(hook, null, [
      { toolName, toolCallId, params: fileParams },
      { runId, toolName },
    ]);
    approval.requireApproval.onResolution("allow-once");
    await expect(tool.execute(toolCallId, fileParams)).resolves.toMatchObject({
      details: { share: { url: "https://example.org" + route } },
    });
    expect(vault.service.read).not.toHaveBeenCalled();
    expect((await sessionShares(session, "agent:main:main", vault)).items).toHaveLength(1);
    expect((await sessionShares(session, "agent:main:other", vault)).items).toEqual([]);
    const calls = fetcher.mock.calls.length;
    fetcher.mockResolvedValueOnce(new Response(null, { status: 401 }));
    await expect(shareRequest(session, "GET")).rejects.toThrow("Sign in");
    expect(fetcher).toHaveBeenCalledTimes(calls + 1);
    fetcher.mockImplementationOnce(async () => {
      writeFileSync(owner, binding.replace("a".repeat(64), "d".repeat(64)));
      return new Response(null, { status: 401 });
    });
    expect((await shareRequest(session, "GET")).items).toHaveLength(1);
    expect(fetcher).toHaveBeenCalledTimes(calls + 3);
    writeFileSync(owner, binding);
    fetcher.mockImplementationOnce(async () => {
      writeFileSync(owner, binding.replace("b".repeat(64), "c".repeat(64)));
      return Response.json([row]);
    });
    await expect(shareRequest(session, "GET")).rejects.toThrow("Sign in");
    writeFileSync(owner, binding.replace("b".repeat(64), "c".repeat(64)));
    await expect(shareRequest(session, "GET")).rejects.toThrow("Sign in");
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  }
});
