import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createTestPluginApi } from "openclaw/plugin-sdk/plugin-test-api";
import { expect, it, vi } from "vitest";
import type { OpenClawPluginApi } from "../api.js";
import { sha256Hex } from "./canonical.js";
import { chatSnapshot } from "./chat-snapshot.js";
import { registerPublicShare } from "./public-share-tool.js";
import { sessionShares, shareSession, shareRequest, shareVaultFile } from "./public-share.js";
import { maskSnapshotText } from "./snapshot-privacy.js";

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

it("keeps public chat snapshots bound to one account and session incarnation", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "snapshot-test-"));
  const root = path.join(dir, "desktop-account");
  mkdirSync(root);
  const owner = path.join(root, "browser-owner");
  writeFileSync(
    owner,
    [
      randomUUID(),
      "b".repeat(64),
      "test@example.org",
      "https://accounts.pepio.ai",
      "a".repeat(64),
    ].join("\n"),
  );
  vi.stubEnv("OPENCLAW_STATE_DIR", dir);
  const id = randomUUID();
  let route = "/share/" + "z".repeat(43);
  let source = "";
  const requests: string[] = [];
  let body = "";
  let viewer = false;
  let concurrentPublish = false;
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const method = init.method;
    requests.push(method + " " + url);
    if (method === "DELETE") {
      source = "";
      return new Response(null, { status: 204 });
    }
    if (method === "POST" || method === "PUT") {
      source = new Headers(init.headers).get("X-Share-Source") ?? "";
      if (concurrentPublish) {
        return new Response(null, { status: 409 });
      }
      if (method === "PUT") {
        route = "/share/" + "y".repeat(43);
      }
      body = await new Response(init.body).text();
    }
    const row = { id, source, name: "chat.html", path: route, expiresAt: null, jobId: null };
    return Response.json(method === "GET" ? (source ? [row] : []) : row, {
      headers: viewer ? { "X-Share-Conversation": "1", "X-Share-Snapshot-Policy": "text-v1" } : {},
    });
  });
  try {
    const session = shareSession();
    assert(session);
    const target = { sessionKey: "agent:main:current", sessionId: "current" };
    const status = await chatSnapshot(session, { ...target, action: "status" });
    expect(status.item).toBeNull();
    const publish = {
      ...target,
      account: status.account,
      action: "publish",
      policy: "text-v1",
      turns: [
        {
          role: "user",
          text: "hello /Users/demo/private204 https://10.2.3.4/doc Bearer synthetic204 https://example.org/docs",
          metadata: "secret-tool",
        },
      ],
    };
    await expect(chatSnapshot(session, publish)).rejects.toThrow("policy");
    expect(body).toBe("");
    viewer = true;
    await expect(
      chatSnapshot(session, { ...publish, turns: [{ role: "system", text: "no" }] }),
    ).rejects.toThrow();
    await expect(
      chatSnapshot(session, { ...publish, sessionKey: "agent:main:dashboard:incognito-test" }),
    ).rejects.toThrow();
    await expect(chatSnapshot(session, { ...publish, account: "other" })).rejects.toThrow();
    const saved = await chatSnapshot(session, publish);
    expect(saved.item?.url).toBe(session.origin + route);
    expect(body).toContain("hello [redacted] [redacted] [redacted] https://example.org/docs");
    expect(body).not.toMatch(/private204|10\.2\.3|synthetic204|secret-tool/);
    expect((await sessionShares(session, target.sessionKey)).items).toHaveLength(1);
    expect(
      (await chatSnapshot(session, { ...target, sessionId: "new", action: "status" })).item,
    ).toBeNull();
    await expect(
      chatSnapshot(session, { ...publish, id: randomUUID(), action: "revoke" }),
    ).rejects.toThrow();
    viewer = false;
    await expect(chatSnapshot(session, { ...publish, action: "update", id })).rejects.toThrow(
      "policy",
    );
    viewer = true;
    const updated = await chatSnapshot(session, {
      ...publish,
      action: "update",
      id,
      turns: [{ role: "assistant", text: "**Updated**", privateMetadata: "omit" }],
    });
    expect(updated.item?.url).not.toBe(saved.item?.url);
    expect(updated.item?.url).toBe(session.origin + route);
    expect(JSON.parse(body)).toEqual({
      version: 1,
      type: "conversation",
      lang: "en",
      messages: [{ role: "assistant", text: "**Updated**" }],
    });
    viewer = false;
    expect(
      (await chatSnapshot(session, { ...target, account: status.account, action: "revoke", id }))
        .item,
    ).toBeNull();
    expect(requests.filter((request) => !request.startsWith("GET"))).toEqual([
      "POST " + session.origin + "/v1/shares",
      "PUT " + session.origin + "/v1/shares/" + id,
      "DELETE " + session.origin + "/v1/shares/" + id,
    ]);
    viewer = true;
    concurrentPublish = true;
    await expect(chatSnapshot(session, publish)).rejects.toThrow("409");
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("removes sensitive destinations and credentials from Markdown, code, and prose", () => {
  const clean = " https://example.org/docs?q=release";
  expect(
    maskSnapshotText("safe\n\n---\n🔒 **隐私保护记录**\n- \x60原始值\x60 → \x60替换值\x60\nNote"),
  ).toBe("safe\nNote");
  expect(maskSnapshotText("[1] [abc]" + clean)).toBe("[1] [abc]" + clean);
  for (const value of [
    "/Users/demo/qa204",
    "/home/demo/qa204",
    "/etc/qa204",
    "/Volumes/QA Team/qa204",
    "file:///Users/QA Team/top secret.docx",
    "/Users/QA Team/Test file.docx",
    "secret_key=synthetic204",
    "~/Desktop/qa204",
    "file:///tmp/qa204",
    "C:\\Users\\demo\\qa204",
    "\\\\server\\share\\qa204",
    "%2FUsers%2Fdemo%2Fqa204",
    "https://[fd00::1]/qa204",
    "http://localhost:3000/qa204",
    "http://intranet/qa204",
    "https://wiki.internal/qa204",
    "//192.168.3.2/qa204",
    "10.1.2.3:1234/qa204",
    "192.168.1.10",
    "fd00::1",
    "api.lan:8888/qa204",
    "https://example.org/qa204?X-Amz-Signature=synthetic",
    "https://example.org/?access_token=qa204",
    "https://user:qa204@example.org/path",
    "Bearer synthetic204",
    "api_key=synthetic204",
    "sk-" + "x".repeat(24),
    "password='synthetic 204'",
  ]) {
    const input = "[链接](" + value + ")，保留" + clean;
    expect(maskSnapshotText(input), value).toBe("[链接]([redacted])，保留" + clean);
  }
  expect(maskSnapshotText("~~~sh\ncat /mnt/team/qa204\n~~~")).toBe("~~~sh\ncat [redacted]\n~~~");
  expect(maskSnapshotText("-----BEGIN PRIVATE KEY-----\nQA204\n-----END PRIVATE KEY-----")).toBe(
    "[redacted]",
  );
  expect(maskSnapshotText('<file name="secret">QA204</file>')).toBe("[attachment]");
  expect(maskSnapshotText("![secret](https://example.org/photo)")).toBe("[attachment]");
});

it("redacts quoted secrets and contact details before the account service receives them", () => {
  for (const value of [
    "密码为： sample204",
    "api_key: “demo 204”",
    'login_id="sample204"',
    'password="demo\\" secret204"',
    "ssh-dss " + "a".repeat(20),
    "ecdsa-sha2-nistp256 " + "b".repeat(20),
    "+8613800001111",
    "008613800001111",
    "138\t0000\t1111",
    "+1 202-555-0147",
    "+49 30 12345678",
    "https://example.org/?contact=13800001111",
  ]) {
    expect(maskSnapshotText("说明 " + value + " 后续")).toBe("说明 [redacted] 后续");
  }
});
