import assert from "node:assert/strict";
import { it } from "vitest";
import { commitment } from "./people-test-kit.ts";
import { work, mount, flush } from "./works-view-kit.ts";

it("opens the result section for a partial work without running the task again", async () => {
  const reviewed = work("w1", {
    state: {
      ...work("w1").state,
      primary: "ended_incomplete",
      nextStep: { kind: "review_result" },
    },
    tasks: [{ id: "t1", title: "查航班", status: "failed", phase: "partial", superseded: false }],
  });
  const f = mount(
    { view: "work", work: "w1" },
    {
      "nexus.work.list": { works: [reviewed], total: 1, offset: 0 },
      "nexus.work.get": { ...reviewed, links: [], events: [], controls: [] },
    },
  );
  await flush();
  const target = f.container
    .querySelector<HTMLElement>(".nx-ck-partial")
    ?.closest<HTMLElement>(".nx-sec");
  assert.ok(target);
  let scrolled = false;
  target.scrollIntoView = () => {
    scrolled = true;
  };
  const button = f.container.querySelector<HTMLButtonElement>(
    'button[data-nx-act="review-result"]',
  );
  assert.ok(button);
  button.click();
  assert.ok(scrolled);
});

it("locates the commitment that requires review even when there are other records", async () => {
  const reviewed = work("w1", {
    state: {
      ...work("w1").state,
      primary: "needs_you",
      nextStep: { kind: "review_result" },
      reasons: [
        { code: "prerequisite_missing", objectKind: "commitment", objectId: "cm2", actor: "user" },
      ],
    },
  });
  const f = mount(
    { view: "work", work: "w1" },
    {
      "nexus.work.list": { works: [reviewed], total: 1, offset: 0 },
      "nexus.work.get": { ...reviewed, links: [], events: [], controls: [] },
      "nexus.commitment.list": {
        items: ["cm1", "cm2"].map((id) => ({ role: "required", commitment: commitment(id, id) })),
      },
    },
  );
  await flush();
  const target = f.container.querySelector<HTMLElement>(".nx-cm-review");
  assert.ok(target?.textContent?.includes("cm2"));
  assert.ok(target);
  let scrolled = false;
  target.scrollIntoView = () => {
    scrolled = true;
  };
  const button = f.container.querySelector<HTMLButtonElement>(
    'button[data-nx-act="review-result"]',
  );
  assert.ok(button);
  button.click();
  assert.ok(scrolled);
});
