import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { work, mount, flush, q, click, dialogButton } from "./works-view-kit.ts";
describe("work input", () => {
  const origin = "agent:main:original";
  const waitingTask = {
    id: "t1",
    ownerId: "o",
    status: "clarifying",
    updatedAt: 123,
    summary: "请确认草稿或提出修改意见。\n主题：项目进展",
    originSessionKey: origin,
  };
  function waitingWork(
    replies: Record<string, unknown> = {},
    canWrite = true,
    summary = waitingTask.summary,
  ) {
    return mount(
      { view: "work", work: "w1" },
      {
        "nexus.work.get": work("w1", {
          state: {
            primary: "needs_you",
            flags: [],
            reasons: [],
            nextStep: { kind: "provide_input", objectId: "t1" },
          },
          tasks: [
            {
              ...waitingTask,
              id: "other",
              summary: "另一个问题",
              phase: "waiting_input",
              superseded: false,
            },
            { ...waitingTask, summary, title: "邮件", phase: "waiting_input", superseded: false },
          ],
          links: [],
          events: [],
          controls: [],
        }),
        "nexus.task.get": { task: { ...waitingTask, summary }, workId: "w1", pendingDecisions: [] },
        "sessions.resolve": { ok: true, key: origin },
        "chat.send": { status: "started" },
        "nexus.work.control": { outcome: "input_resolved" },
        ...replies,
      },
      { canWrite },
    );
  }
  it.each(["请确认是否删除草稿", "无需确认草稿", "请确认收件地址", "Do not confirm the draft"])(
    "does not offer confirmation for %s",
    async (question) => {
      const f = waitingWork({}, true, question);
      await flush();
      click(f.container, '[data-nx-act="work-input"]');
      assert.equal(dialogButton(f.container, "确认当前草稿"), undefined);
      assert.ok(dialogButton(f.container, "提交并继续"));
    },
  );

  it("confirms the reviewed draft once in the original chat without approving delivery", async () => {
    const f = waitingWork();
    await flush();
    click(f.container, '[data-nx-act="work-input"]');
    const button = dialogButton(f.container, "确认当前草稿");
    assert.ok(button);
    const box = f.container.querySelector<HTMLTextAreaElement>(".nx-dialog textarea")!;
    box.value = "请改标题";
    box.dispatchEvent(new Event("input"));
    assert.ok(button.disabled);
    box.value = "";
    box.dispatchEvent(new Event("input"));
    button.click();
    button.click();
    await flush();
    const sends = f.calls.filter((c) => c.method === "chat.send");
    assert.equal(sends.length, 1);
    assert.equal(sends[0]?.params?.sessionKey, origin);
    assert.equal(sends[0]?.params?.deliver, false);
    assert.match(String(sends[0]?.params?.message), /t1.*确认当前草稿.*不授权发送/s);
    assert.deepEqual(f.opened, [{ id: origin }]);
    assert.equal(
      f.calls.find((c) => c.method === "nexus.work.control")?.params?.action,
      "answer_input",
    );
  });

  it("rejects a changed draft or a different original session without sending", async () => {
    for (const replies of [
      { "nexus.task.get": { task: { ...waitingTask, summary: "请确认新草稿" }, workId: "w1" } },
      { "sessions.resolve": { ok: true, key: "agent:main:different" } },
    ]) {
      const f = waitingWork(replies);
      await flush();
      click(f.container, '[data-nx-act="work-input"]');
      assert.match(f.container.querySelector(".nx-dialog")?.textContent ?? "", /主题：项目进展/);
      dialogButton(f.container, "确认当前草稿")!.click();
      await flush();
      assert.ok(q(f.container, '.nx-dialog [role="alert"]')?.textContent);
      assert.ok(
        !f.calls.some((c) => c.method === "chat.send" || c.method === "nexus.work.control"),
      );
      assert.equal(f.opened.length, 0);
    }
  });

  it("offers optional context for legacy tasks without inventing a question or picking another task", async () => {
    const legacy = { ...waitingTask, summary: null, phase: "running", superseded: false };
    const f = waitingWork({
      "nexus.work.get": work("w1", {
        tasks: [
          { ...legacy, id: "t2", title: "机票" },
          { ...legacy, title: "邮件" },
          { ...legacy, id: "old", superseded: true },
        ],
        links: [],
        events: [],
        controls: [],
      }),
      "nexus.task.get": { task: legacy, workId: "w1", pendingDecisions: [] },
    });
    await flush();
    assert.equal(f.container.querySelectorAll('[data-nx-act="work-input"]').length, 2);
    assert.ok(!f.container.querySelector(".nx-ask")?.textContent?.includes("需要你补充"));
    click(f.container, '[data-nx-act="work-input"][data-nx-id="t1"]');
    const box = f.container.querySelector<HTMLTextAreaElement>(".nx-dialog textarea")!;
    assert.equal(dialogButton(f.container, "确认当前草稿"), undefined);
    assert.ok(box.closest(".nx-work-input")?.querySelector(".nx-label"));
    box.value = "修改邮件标题";
    box.dispatchEvent(new Event("input"));
    dialogButton(f.container, "提交并继续")!.click();
    await flush();
    assert.deepEqual(f.opened, [{ id: origin }]);
    assert.match(
      String(f.calls.find((c) => c.method === "chat.send")?.params?.message),
      /t1.*修改邮件标题/s,
    );
  });
  it.each([
    ["work-handled", "我已处理", "handled_input"],
    ["work-cancel-input", "不再需要", "cancel_input"],
  ])("resolves %s without any model or mail", async (button, label, action) => {
    const f = waitingWork();
    await flush();
    click(f.container, '[data-nx-act="' + button + '"]');
    assert.ok(!f.calls.some((c) => c.method === "nexus.work.control"));
    dialogButton(f.container, label!)!.click();
    await flush();
    assert.equal(f.calls.find((c) => c.method === "nexus.work.control")?.params?.action, action);
    assert.ok(!f.calls.some((c) => c.method === "chat.send"));
  });
  it("never forwards a standalone stop request to the agent", async () => {
    const f = waitingWork();
    await flush();
    click(f.container, '[data-nx-act="work-input"]');
    const box = f.container.querySelector<HTMLTextAreaElement>(".nx-dialog textarea")!;
    box.value = "不发送了";
    box.dispatchEvent(new Event("input"));
    dialogButton(f.container, "提交并继续")!.click();
    await flush();
    assert.ok(!f.calls.some((c) => c.method === "chat.send"));
    assert.ok(dialogButton(f.container, "不再需要"));
  });
  it.each([false, true])(
    "shows saved results and opens only the matching source (ended=%s)",
    async (ended) => {
      const f = waitingWork({
        "nexus.work.get": work("w1", {
          terminal: ended
            ? { id: "r", reason: "partial", resultAtClose: "partial", recordedAt: 123 }
            : null,
          tasks: [
            {
              ...waitingTask,
              title: "Review",
              status: "planning",
              phase: ended ? "partial" : "queued",
              summary: "Budget",
              superseded: false,
            },
          ],
          notes: [
            { taskId: "t1", text: "Total 126.50" },
            { taskId: "other", text: "unrelated" },
          ],
          links: [],
          events: [],
          controls: [],
        }),
      });
      await flush();
      assert.match(f.container.textContent ?? "", /Total 126.50/);
      assert.doesNotMatch(f.container.textContent ?? "", /unrelated/);
      click(f.container, '[data-nx-act="work-source"]');
      await flush();
      assert.deepEqual(f.opened, [{ id: origin }]);
      assert.ok(!f.calls.some((c) => c.method === "chat.send"));
    },
  );
  it("opens the source without sending and submits a clarification only to that conversation", async () => {
    const f = waitingWork();
    await flush();
    click(f.container, '[data-nx-act="work-source"]');
    await flush();
    assert.deepEqual(f.opened, [{ id: origin }]);
    assert.ok(!f.calls.some((c) => c.method === "chat.send"));
    click(f.container, '[data-nx-act="work-input"]');
    const input = f.container.querySelector<HTMLTextAreaElement>(".nx-dialog textarea")!;
    const submit = dialogButton(f.container, "提交并继续")!;
    assert.ok(submit.disabled);
    input.value = "修改标题，先不要发送";
    input.dispatchEvent(new Event("input"));
    submit.click();
    submit.click();
    await flush();
    const sends = f.calls.filter((c) => c.method === "chat.send");
    assert.equal(sends.length, 1);
    assert.equal(sends[0]?.params?.sessionKey, origin);
    assert.match(String(sends[0]?.params?.message), /t1.*修改标题，先不要发送/s);
    assert.equal(f.opened.length, 2);
    assert.equal(
      f.calls.find((c) => c.method === "nexus.work.control")?.params?.action,
      "answer_input",
    );
    assert.equal(q(f.container, ".nx-dialog"), null);
  });
  it("does not retry chat after an accepted reply when bookkeeping fails", async () => {
    const f = waitingWork({
      "nexus.work.control": () => {
        throw new Error("stale");
      },
    });
    await flush();
    click(f.container, '[data-nx-act="work-input"]');
    const box = f.container.querySelector<HTMLTextAreaElement>(".nx-dialog textarea")!;
    box.value = "更新标题";
    box.dispatchEvent(new Event("input"));
    dialogButton(f.container, "提交并继续")!.click();
    await flush();
    assert.equal(f.calls.filter((c) => c.method === "chat.send").length, 1);
    assert.equal(q(f.container, ".nx-dialog"), null);
    assert.match(f.container.textContent ?? "", /无需重复提交/);
  });
  it("keeps replies local if the conversation is gone or the task changed", async () => {
    for (const reply of [
      { "sessions.resolve": { ok: false } },
      { "nexus.task.get": { task: waitingTask, workId: "another" } },
      { "nexus.task.get": { task: { ...waitingTask, ownerId: "another" }, workId: "w1" } },
      { "nexus.task.get": { task: waitingTask, workId: "w1", pendingDecisions: [{}] } },
      { "nexus.task.get": { task: waitingTask, workId: "w1", readyExecutions: [{}] } },
      { "nexus.task.get": { task: { ...waitingTask, updatedAt: 456 }, workId: "w1" } },
    ]) {
      const f = waitingWork(reply);
      await flush();
      click(f.container, '[data-nx-act="work-input"]');
      const input = f.container.querySelector<HTMLTextAreaElement>(".nx-dialog textarea")!;
      input.value = "保留草稿";
      input.dispatchEvent(new Event("input"));
      dialogButton(f.container, "提交并继续")!.click();
      await flush();
      assert.ok(q(f.container, '.nx-dialog [role="alert"]')?.textContent);
      assert.equal(input.value, "保留草稿");
      assert.equal(f.opened.length, 0);
      assert.ok(!f.calls.some((c) => c.method === "chat.send"));
    }
    const reader = waitingWork({}, false);
    await flush();
    assert.equal(q(reader.container, '[data-nx-act="work-input"]'), null);
  });

  it("retains the answer and reuses its key after a failed submission", async () => {
    let attempts = 0;
    const f = waitingWork({
      "chat.send": () => ({ status: ++attempts === 1 ? "failed" : "started" }),
    });
    await flush();
    click(f.container, '[data-nx-act="work-input"]');
    const input = f.container.querySelector<HTMLTextAreaElement>(".nx-dialog textarea")!;
    input.value = "修改标题";
    input.dispatchEvent(new Event("input"));
    const submit = dialogButton(f.container, "提交并继续")!;
    submit.click();
    await flush();
    assert.equal(f.opened.length, 0);
    assert.equal(input.value, "修改标题");
    assert.ok(!input.readOnly);
    submit.click();
    await flush();
    const sends = f.calls.filter((c) => c.method === "chat.send");
    assert.equal(sends.length, 2);
    assert.ok(sends[0]?.params?.idempotencyKey);
    assert.deepEqual(sends[0]?.params, sends[1]?.params);
    assert.equal(sends[0]?.params?.deliver, false);
    assert.deepEqual(f.opened, [{ id: origin }]);
  });
});
