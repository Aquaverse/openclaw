// The console and Agent surface of people (nexus.counterpart.*, nexus_counterpart_*): scopes, validation, the name-taken and
// preview answers the page needs, owner isolation, the work_changed events, and what the Agent can and cannot do.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it, vi } from "vitest";
import { createCommitmentRpcHandlers } from "./commitment-rpc.js";
import { createCounterpartRpcHandlers } from "./counterpart-rpc.js";
import { createEventBridge, type WorkChangedPayload } from "./events.js";
import type { TaskStore } from "./store/host.js";
import { applyMigrations } from "./store/kernel.js";
import { createNexusKernel } from "./store/nexus-kernel.js";
import type { Principal } from "./store/types.js";
import { COUNTERPART_TOOL_NAMES, createCounterpartTools } from "./tools/counterpart-tools.js";
import { createWorkRpcHandlers } from "./work-rpc.js";

const A: Principal = { ownerId: "owner-a" };
const B: Principal = { ownerId: "owner-b" };

function setup() {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  const tx = <T>(run: () => T): T => {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = run();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  };
  applyMigrations(db, tx);
  const kernel = createNexusKernel(db, tx);
  const store = new Proxy(
    {},
    {
      get: (_t, name: string) =>
        name === "then"
          ? undefined
          : async (input: unknown) => (Reflect.get(kernel, name) as (v: unknown) => unknown)(input),
    },
  ) as TaskStore;
  let clock = 70_000_000;
  const emitted: WorkChangedPayload[] = [];
  const events = createEventBridge();
  events.attach((_event, payload) => {
    emitted.push(payload as WorkChangedPayload);
  });
  let principal: Principal | undefined = A;
  const handlers = new Map<string, { run: (o: never) => unknown; scope: string }>();
  const deps = {
    getStore: async () => store,
    events,
    resolvePrincipal: () => principal,
    now: () => (clock += 1000),
  };
  for (const [method, run, scope] of [
    ...createCounterpartRpcHandlers(deps),
    ...createCommitmentRpcHandlers(deps),
    ...createWorkRpcHandlers(deps),
  ]) {
    handlers.set(method, { run: run as never, scope });
  }
  type Answer = {
    ok: boolean;
    payload?: Record<string, any>;
    error?: { code: string; message: string };
  };
  const call = async (method: string, params: Record<string, unknown> = {}): Promise<Answer> => {
    let answer: Answer | undefined;
    await handlers.get(method)!.run({
      params,
      respond: (ok: boolean, payload?: Record<string, any>, error?: any) => {
        answer = { ok, payload, error };
      },
    } as never);
    assert.ok(answer, `${method} did not respond`);
    return answer;
  };
  const tool = async (name: string, params: Record<string, unknown>) => {
    const found = createCounterpartTools(
      { getStore: async () => store, resolvePrincipal: () => principal, now: () => clock },
      { sessionKey: "agent:main:main", agentId: "main" },
    ).find((t) => t.name === name);
    assert.ok(found, name);
    return ((await found.execute("c1", params as never)) as { details: Record<string, any> })
      .details;
  };
  return {
    call,
    tool,
    emitted,
    handlers,
    as: (next: Principal | undefined) => {
      principal = next;
    },
  };
}

describe("counterpart rpc", () => {
  const s = setup();
  const create = async (displayName: string, over: Record<string, unknown> = {}) => {
    const out = await s.call("nexus.counterpart.create", { displayName, ...over });
    assert.equal(out.ok, true, JSON.stringify(out.error));
    return out;
  };

  it("registers reads under operator.read and writes under operator.write", () => {
    const scopes = Object.fromEntries([...s.handlers].map(([m, h]) => [m, h.scope]));
    for (const m of ["list", "directory", "get", "resolve", "pending", "dismissed"]) {
      assert.equal(scopes[`nexus.counterpart.${m}`], "operator.read", m);
    }
    for (const m of [
      "create",
      "update",
      "contactAdd",
      "contactRemove",
      "deactivate",
      "restore",
      "claim",
      "merge",
      "notPerson",
      "dismissalRestore",
    ]) {
      assert.equal(scopes[`nexus.counterpart.${m}`], "operator.write", m);
    }
  });

  it("reads only the signed-in workspace directory and discards a reply after sign-out", async () => {
    const state = mkdtempSync(path.join(os.tmpdir(), "directory-"));
    const account = path.join(state, "desktop-account");
    const user = randomUUID();
    const proof = "d".repeat(64);
    const body = {
      items: [
        {
          name: "Sam",
          email: "sam@example.org",
          job_title: "Design",
          is_self: false,
          private: "omit",
        },
      ],
      total: 1,
    };
    const fetcher = vi.fn(async (_url: string, _init: RequestInit) => Response.json(body));
    vi.stubEnv("OPENCLAW_STATE_DIR", state);
    vi.stubGlobal("fetch", fetcher);
    try {
      mkdirSync(account);
      const file = path.join(account, "browser-owner");
      const record = [
        user,
        "a".repeat(64),
        "me@example.org",
        "https://accounts.example.org",
        "share",
        "models",
        "f".repeat(64),
      ];
      writeFileSync(file, record.join("\n"));
      const method = "nexus.counterpart.directory";
      assert.equal((await s.call(method)).payload?.status, "sign-in");
      writeFileSync(file, [...record, proof].join("\n"));
      assert.equal((await s.call(method, { org_id: "other" })).error?.code, "nexus_invalid_params");
      assert.equal(fetcher.mock.calls.length, 0);
      const query = { keyword: "sam", offset: 0, limit: 50 };
      assert.deepEqual((await s.call(method, query)).payload, {
        ownerId: A.ownerId,
        status: "ok",
        total: 1,
        items: [{ name: "Sam", email: "sam@example.org", jobTitle: "Design", isSelf: false }],
      });
      const [url, init] = fetcher.mock.calls[0]!;
      assert.equal(url, "https://accounts.example.org/v1/gateway/directory");
      assert.equal(new Headers(init.headers).get("authorization"), `Directory ${user}:${proof}`);
      assert.equal(init.redirect, "error");
      assert.ok(typeof init.body === "string");
      assert.deepEqual(JSON.parse(init.body), query);
      fetcher.mockResolvedValueOnce(new Response(null, { status: 403 }));
      assert.equal((await s.call(method)).payload?.status, "forbidden");
      fetcher.mockResolvedValueOnce(new Response(null, { status: 401 }));
      assert.equal((await s.call(method)).payload?.status, "sign-in");
      fetcher.mockResolvedValueOnce(new Response(null, { status: 204 }));
      assert.equal((await s.call(method)).payload?.status, "no-organization");
      fetcher.mockRejectedValueOnce(new Error("sensitive network details"));
      assert.equal((await s.call(method)).payload?.status, "unavailable");
      fetcher.mockImplementationOnce(async () => {
        writeFileSync(path.join(account, "sign-in-required"), "");
        return Response.json(body);
      });
      assert.deepEqual((await s.call(method)).payload, { ownerId: A.ownerId, status: "sign-in" });
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
      rmSync(state, { recursive: true, force: true });
    }
  });

  it("creates, answers name_taken with the candidates, then allows the same name when told to", async () => {
    const first = await create("钱经理", {
      relation: { relation: "client", scopeLabel: "华东" },
      aliases: ["老钱"],
      contacts: [
        { type: "email", value: "q@example.com" },
        { type: "telegram_user", value: "987654321" },
      ],
    });
    assert.equal(first.payload?.outcome, "created");
    assert.equal(first.payload?.counterpart.confirmation, "confirmed");
    const fetched = await s.call("nexus.counterpart.get", {
      counterpartId: first.payload?.counterpart.id,
    });
    assert.deepEqual(
      fetched.payload?.view.counterpart.contacts.map(
        ({ type, value }: { type: string; value: string }) => [type, value],
      ),
      [
        ["email", "q@example.com"],
        ["telegram_user", "987654321"],
      ],
    );
    for (const keyword of ["钱经理", "老钱"]) {
      const result = await s.tool("nexus_counterpart_search", { keyword });
      assert.equal(result.total, 1);
      assert.equal(result.people[0].counterpartId, first.payload?.counterpart.id);
      assert.deepEqual(
        result.people[0].contacts,
        fetched.payload?.view.counterpart.contacts.map(
          ({ type, label, value }: { type: string; label: string; value: string }) => ({
            type,
            label,
            value,
          }),
        ),
      );
    }
    const taken = await s.call("nexus.counterpart.create", { displayName: "钱经理" });
    assert.equal(taken.ok, true);
    assert.equal(taken.payload?.outcome, "name_taken");
    assert.equal(taken.payload?.candidates.length, 1);
    const again = await create("钱经理", { allowSameName: true });
    assert.equal(again.payload?.outcome, "created");
    const found = await s.call("nexus.counterpart.resolve", { name: "老钱" });
    assert.equal(found.payload?.match, "one");
    const bad = await s.call("nexus.counterpart.create", {
      displayName: "x",
      relation: { relation: "boss" },
    });
    assert.equal(bad.error?.code, "nexus_invalid_params");
    const badContact = await s.call("nexus.counterpart.create", {
      displayName: "y",
      contacts: [{ type: "fax", value: "1" }],
    });
    assert.equal(badContact.error?.code, "nexus_invalid_params");
  });

  it("previews a deactivation, needs a reason, tells the Work page, and lists the person as inactive", async () => {
    const p = (await create("孙工")).payload?.counterpart;
    const w = await s.call("nexus.work.create", { title: "孙工的工作" });
    const workId = w.payload?.workId ?? w.payload?.work?.id;
    assert.ok(workId);
    const cm = await s.call("nexus.commitment.create", {
      requirementText: "交图纸",
      responsible: { kind: "counterpart", counterpartId: p.id },
      workId,
    });
    assert.equal(cm.ok, true, JSON.stringify(cm.error));
    const preview = await s.call("nexus.counterpart.deactivate", {
      counterpartId: p.id,
      dryRun: true,
    });
    assert.equal(preview.payload?.outcome, "preview");
    assert.equal(preview.payload?.impact.openCommitments, 1);
    assert.equal(preview.payload?.impact.works[0]?.workId, workId);
    const noReason = await s.call("nexus.counterpart.deactivate", { counterpartId: p.id });
    assert.equal(noReason.payload?.outcome, "reason_required");
    s.emitted.length = 0;
    const done = await s.call("nexus.counterpart.deactivate", {
      counterpartId: p.id,
      reason: "不再合作",
      expectedRevision: p.revision,
    });
    assert.equal(done.payload?.outcome, "deactivated");
    assert.ok(s.emitted.some((e) => e.workId === workId));
    // The list answers with the total, the counts of the segments, and takes a keyword and the attention filter.
    const found = await s.call("nexus.counterpart.list", { keyword: "孙", limit: 5, offset: 0 });
    assert.equal(found.payload?.total, found.payload?.items.length);
    assert.equal(typeof found.payload?.counts.all, "number");
    assert.equal(typeof found.payload?.counts.attention, "number");
    assert.equal((await s.call("nexus.counterpart.list", { attention: true })).error, undefined);
    assert.equal(
      (await s.call("nexus.counterpart.list", { attention: "yes" })).error?.code,
      "nexus_invalid_params",
    );
    const inactive = await s.call("nexus.counterpart.list", { lifecycle: "inactive" });
    assert.ok(inactive.payload?.items.some((i: { id: string }) => i.id === p.id));
    const again = await s.call("nexus.counterpart.deactivate", {
      counterpartId: p.id,
      reason: "x",
    });
    assert.equal(again.error?.code, "nexus_counterpart_state");
    const pending = await s.call("nexus.counterpart.pending");
    assert.ok(pending.payload?.groups.some((g: { raw: string }) => g.raw === "孙工"));
    const claim = await s.call("nexus.counterpart.claim", { counterpartId: p.id, raw: "孙工" });
    assert.equal(
      claim.error?.code,
      "nexus_not_found",
      "an inactive person cannot take Commitments",
    );
    const back = await s.call("nexus.counterpart.restore", { counterpartId: p.id });
    assert.equal(back.payload?.outcome, "restored");
    const claimed = await s.call("nexus.counterpart.claim", { counterpartId: p.id, raw: "孙工" });
    assert.equal(claimed.payload?.outcome, "claimed");
    assert.equal(claimed.payload?.resolved, 1);
    const view = await s.call("nexus.counterpart.get", { counterpartId: p.id });
    assert.equal(view.payload?.view.responsible.length, 1);
    assert.equal(view.payload?.view.related[0]?.title, "孙工的工作");
  });

  it("edits contact methods and keeps every owner apart", async () => {
    const p = (await create("周老师")).payload?.counterpart;
    const add = await s.call("nexus.counterpart.contactAdd", {
      counterpartId: p.id,
      contact: { type: "im", value: "zhou_wx", label: "微信" },
    });
    assert.equal(add.payload?.outcome, "added");
    const endpointId = add.payload?.counterpart.contacts[0]?.id;
    const stale = await s.call("nexus.counterpart.update", {
      counterpartId: p.id,
      changes: { displayName: "周教授" },
      expectedRevision: 1,
    });
    assert.equal(stale.error?.code, "nexus_revision_conflict");
    s.as(B);
    assert.equal(
      (await s.call("nexus.counterpart.get", { counterpartId: p.id })).error?.code,
      "nexus_not_found",
    );
    assert.equal(
      (await s.call("nexus.counterpart.contactRemove", { counterpartId: p.id, endpointId })).error
        ?.code,
      "nexus_not_found",
    );
    assert.equal((await s.call("nexus.counterpart.list")).payload?.items.length, 0);
    s.as(undefined);
    assert.equal((await s.call("nexus.counterpart.list")).error?.code, "nexus_no_principal");
    s.as(A);
    const removed = await s.call("nexus.counterpart.contactRemove", {
      counterpartId: p.id,
      endpointId,
    });
    assert.equal(removed.payload?.outcome, "removed");
    assert.equal(removed.payload?.counterpart.contacts.length, 0);
  });

  it("merges two records of one person through the console methods, and tells the Works the commitments moved", async () => {
    const keep = (await create("接口保留")).payload?.counterpart;
    const gone = (await create("接口消失", { allowSameName: true })).payload?.counterpart;
    const w = await s.call("nexus.work.create", { title: "合并的工作" });
    const workId = w.payload?.workId ?? w.payload?.work?.id;
    const cm = await s.call("nexus.commitment.create", {
      requirementText: "合并前的承诺",
      responsible: { kind: "counterpart", counterpartId: gone.id },
      workId,
    });
    assert.equal(cm.ok, true, JSON.stringify(cm.error));
    const bad = await s.call("nexus.counterpart.merge", { counterpartId: gone.id });
    assert.equal(bad.error?.code, "nexus_invalid_params");
    const same = await s.call("nexus.counterpart.merge", {
      counterpartId: gone.id,
      intoId: gone.id,
    });
    assert.equal(same.error?.code, "nexus_invalid_params");
    const preview = await s.call("nexus.counterpart.merge", {
      counterpartId: gone.id,
      intoId: keep.id,
      dryRun: true,
    });
    assert.equal(preview.payload?.outcome, "preview");
    assert.equal(preview.payload?.impact.openCommitments, 1);
    s.emitted.length = 0;
    const done = await s.call("nexus.counterpart.merge", {
      counterpartId: gone.id,
      intoId: keep.id,
      expectedRevision: gone.revision,
    });
    assert.equal(done.payload?.outcome, "merged", JSON.stringify(done));
    assert.ok(s.emitted.some((e) => e.workId === workId));
    const view = await s.call("nexus.counterpart.get", { counterpartId: keep.id });
    assert.equal(view.payload?.view.responsible.length, 1);
    const old = await s.call("nexus.counterpart.get", { counterpartId: gone.id });
    assert.equal(old.payload?.view.counterpart.mergedInto, keep.id);
    const again = await s.call("nexus.counterpart.merge", {
      counterpartId: gone.id,
      intoId: keep.id,
    });
    assert.equal(again.error?.code, "nexus_counterpart_state");
  });

  it("splits one record into two people and moves a contact to the right one, through the console methods", async () => {
    const one = (
      await create("接口一分二", { contacts: [{ type: "email", value: "split@example.com" }] })
    ).payload?.counterpart;
    const w = await s.call("nexus.work.create", { title: "拆分的工作" });
    const workId = w.payload?.workId ?? w.payload?.work?.id;
    const cm = await s.call("nexus.commitment.create", {
      requirementText: "拆分前的承诺",
      responsible: { kind: "counterpart", counterpartId: one.id },
      workId,
    });
    assert.equal(cm.ok, true, JSON.stringify(cm.error));
    const commitmentId = cm.payload?.commitment?.id;
    // Malformed picks are refused before anything is read.
    for (const bad of [
      { counterpartId: one.id },
      { counterpartId: one.id, displayName: "新", contactIds: "ep_1" },
      { counterpartId: one.id, displayName: "新", commitmentIds: [5] },
      { counterpartId: one.id, displayName: "新", kind: "robot" },
    ]) {
      assert.equal(
        (await s.call("nexus.counterpart.split", bad)).error?.code,
        "nexus_invalid_params",
        JSON.stringify(bad),
      );
    }
    const stranger = await s.call("nexus.counterpart.split", {
      counterpartId: one.id,
      displayName: "接口另一位",
      commitmentIds: ["cm_not_mine"],
    });
    assert.equal(stranger.error?.code, "nexus_invalid_params");
    assert.match(stranger.error?.message ?? "", /bad_selection/);
    const preview = await s.call("nexus.counterpart.split", {
      counterpartId: one.id,
      displayName: "接口另一位",
      commitmentIds: [commitmentId],
      contactIds: [one.contacts[0].id],
      dryRun: true,
    });
    assert.equal(preview.payload?.outcome, "preview");
    assert.equal(preview.payload?.impact.movedOpenCommitments, 1);
    s.emitted.length = 0;
    const done = await s.call("nexus.counterpart.split", {
      counterpartId: one.id,
      displayName: "接口另一位",
      commitmentIds: [commitmentId],
      contactIds: [one.contacts[0].id],
      expectedRevision: one.revision,
    });
    assert.equal(done.payload?.outcome, "split", JSON.stringify(done));
    assert.ok(
      s.emitted.some((e) => e.workId === workId),
      "the Work page hears about it",
    );
    const other = done.payload?.created;
    // A contact on the wrong person: move it back, and a bad request is refused.
    assert.equal(
      (await s.call("nexus.counterpart.contactMove", { counterpartId: other.id })).error?.code,
      "nexus_invalid_params",
    );
    const missing = await s.call("nexus.counterpart.contactMove", {
      counterpartId: other.id,
      endpointId: "ep_nope",
    });
    assert.equal(missing.error?.code, "nexus_not_found");
    const back = await s.call("nexus.counterpart.contactMove", {
      counterpartId: other.id,
      endpointId: one.contacts[0].id,
      toId: one.id,
      dryRun: true,
    });
    assert.equal(back.payload?.impact.to.displayName, "接口一分二");
    const moved = await s.call("nexus.counterpart.contactMove", {
      counterpartId: other.id,
      endpointId: one.contacts[0].id,
      toId: one.id,
      fromStart: true,
    });
    assert.equal(moved.payload?.outcome, "moved", JSON.stringify(moved));
    assert.equal(moved.payload?.target.contacts.length, 1);
  });

  it("answers 'not a person' for each destination, and keeps the dismissed names listed until they are restored", async () => {
    for (const text of ["接口会场", "接口市场部"]) {
      const out = await s.call("nexus.commitment.create", {
        requirementText: `${text}的事`,
        responsible: { kind: "name", name: text },
      });
      assert.equal(out.ok, true, JSON.stringify(out.error));
    }
    const badDest = await s.call("nexus.counterpart.notPerson", {
      raw: "接口会场",
      destination: "robot",
    });
    assert.equal(badDest.error?.code, "nexus_invalid_params");
    const dismissed = await s.call("nexus.counterpart.notPerson", {
      raw: "接口会场",
      destination: "dismiss",
    });
    assert.equal(dismissed.payload?.outcome, "dismissed");
    const list = await s.call("nexus.counterpart.dismissed");
    const entry = list.payload?.items.find((i: { raw: string }) => i.raw === "接口会场");
    assert.ok(entry);
    const pending = await s.call("nexus.counterpart.pending");
    assert.equal(
      pending.payload?.groups.some((g: { raw: string }) => g.raw === "接口会场"),
      false,
    );
    const org = await s.call("nexus.counterpart.notPerson", {
      raw: "接口市场部",
      destination: "organization",
    });
    assert.equal(org.payload?.outcome, "moved");
    const restored = await s.call("nexus.counterpart.dismissalRestore", { dismissalId: entry.id });
    assert.equal(restored.payload?.outcome, "restored");
    const none = await s.call("nexus.counterpart.notPerson", {
      raw: "没有这个称呼",
      destination: "dismiss",
    });
    assert.equal(none.error, undefined);
    assert.equal(none.payload?.outcome, "nothing_to_claim");
  });

  it("refuses a type change to organization that would leave a colleague relation", async () => {
    const p = (await create("接口同事", { relation: { relation: "colleague" } })).payload
      ?.counterpart;
    const out = await s.call("nexus.counterpart.update", {
      counterpartId: p.id,
      changes: { kind: "organization" },
    });
    assert.equal(out.error?.code, "nexus_relation_conflict");
  });

  it("refuses to create an organization that is a colleague, with a message that says why", async () => {
    const out = await s.call("nexus.counterpart.create", {
      displayName: "接口机构同事",
      kind: "organization",
      relation: { relation: "colleague" },
    });
    assert.equal(out.error?.code, "nexus_relation_conflict");
    assert.match(out.error.message, /organization or a team cannot be/);
  });

  it("shows what a person owes most recently edited first, through the console methods", async () => {
    const p = (await create("排序王")).payload?.counterpart;
    const make = async (text: string) => {
      const out = await s.call("nexus.commitment.create", {
        requirementText: text,
        responsible: { kind: "counterpart", counterpartId: p.id },
      });
      assert.equal(out.ok, true, JSON.stringify(out.error));
      return out.payload?.commitment?.id ?? out.payload?.commitmentId;
    };
    const first = await make("先建的");
    await make("后建的");
    const order = async () =>
      (
        await s.call("nexus.counterpart.get", { counterpartId: p.id })
      ).payload?.view.responsible.map((c: { requirementText: string }) => c.requirementText);
    assert.deepEqual(await order(), ["后建的", "先建的"]);
    const edited = await s.call("nexus.commitment.update", {
      commitmentId: first,
      changes: { requirementText: "先建的（改过）" },
    });
    assert.equal(edited.payload?.outcome, "updated", JSON.stringify(edited));
    assert.deepEqual(await order(), ["先建的（改过）", "后建的"]);
  });
});

describe("counterpart tools", () => {
  const s = setup();

  it("names the tools the manifest declares and refuses a call with no quoted words", async () => {
    assert.deepEqual(
      [...COUNTERPART_TOOL_NAMES],
      ["nexus_counterpart_ensure", "nexus_counterpart_get", "nexus_counterpart_search"],
    );
    const noRef = await s.tool("nexus_counterpart_ensure", {
      name: "韩梅梅",
      userStatementRef: " ",
    });
    assert.equal(noRef.ok, false);
    assert.match(noRef.notice, /FAILED/);
  });

  it("creates a stated person, reuses it, and hands back candidates instead of choosing between two", async () => {
    const created = await s.tool("nexus_counterpart_ensure", {
      name: "韩梅梅",
      userStatementRef: "让韩梅梅周五前交稿",
    });
    assert.equal(created.ok, true);
    assert.equal(created.created, true);
    assert.equal(created.confirmedByUser, false);
    const again = await s.tool("nexus_counterpart_ensure", {
      name: "韩梅梅",
      userStatementRef: "再提醒韩梅梅",
    });
    assert.equal(again.created, false);
    assert.equal(again.counterpartId, created.counterpartId);
    await s.call("nexus.counterpart.create", { displayName: "韩梅梅", allowSameName: true });
    const many = await s.tool("nexus_counterpart_ensure", {
      name: "韩梅梅",
      userStatementRef: "韩梅梅说",
    });
    assert.equal(many.ambiguous, true);
    assert.equal(many.candidates.length, 2);
    assert.equal(many.counterpartId, undefined);
  });

  it("shows a live person's contact values to the Agent, withholds an inactive one's, searches by name, and rejects bad ids and kinds", async () => {
    const made = await s.call("nexus.counterpart.create", {
      displayName: "吴总",
      contacts: [{ type: "phone", value: "13800000000", label: "手机" }],
    });
    const id = made.payload?.counterpart.id;
    const got = await s.tool("nexus_counterpart_get", { counterpartId: id });
    assert.equal(got.hasContactInfo, true);
    assert.deepEqual(got.contacts, [{ type: "phone", label: "手机", value: "13800000000" }]);
    const found = await s.tool("nexus_counterpart_search", { keyword: "吴" });
    assert.equal(found.people[0]?.counterpartId, id);
    assert.deepEqual(found.people[0]?.contacts, [
      { type: "phone", label: "手机", value: "13800000000" },
    ]);
    // A person with no contact details has no contacts key at all.
    const bare = await s.call("nexus.counterpart.create", { displayName: "无联系方式者" });
    const bareGot = await s.tool("nexus_counterpart_get", {
      counterpartId: bare.payload?.counterpart.id,
    });
    assert.equal(bareGot.hasContactInfo, false);
    assert.equal(bareGot.contacts, undefined);
    // Once the person is deactivated they are no longer someone to reach: the values are withheld.
    const stopped = await s.call("nexus.counterpart.deactivate", {
      counterpartId: id,
      reason: "不再合作",
    });
    assert.equal(stopped.payload?.outcome, "deactivated");
    const after = await s.tool("nexus_counterpart_get", { counterpartId: id });
    assert.equal(after.hasContactInfo, true);
    assert.equal(after.contacts, undefined);
    assert.equal(JSON.stringify(after).includes("13800000000"), false);
    assert.equal(
      (await s.tool("nexus_counterpart_get", { counterpartId: "../x" })).code,
      "invalid_counterpart_id",
    );
    assert.equal(
      (
        await s.tool("nexus_counterpart_ensure", {
          name: "某",
          userStatementRef: "x",
          kind: "robot",
        })
      ).code,
      "invalid_params",
    );
    s.as(undefined);
    assert.equal((await s.tool("nexus_counterpart_search", {})).code, "no_principal");
  });
});
