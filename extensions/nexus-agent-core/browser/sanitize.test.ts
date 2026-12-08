import { describe, expect, it, vi } from "vitest";
import { NAV_BASE, type NexusRoute } from "./route.ts";
import { mountSanitized } from "./sanitize.ts";

const hrefOf = (route: NexusRoute) => `/nexus?route=${route.view}`;

function mount(html: string) {
  const container = document.createElement("div");
  document.body.append(container);
  const navigate = vi.fn();
  const dispose = mountSanitized(container, html, hrefOf, navigate);
  return { container, navigate, dispose };
}

describe("mountSanitized", () => {
  it("keeps the tags and class tokens the renderers use", () => {
    const { container } = mount(
      '<h1>事项</h1><table><thead><tr><th>编号</th></tr></thead><tbody><tr><td class="pending"><code>T1</code></td></tr></tbody></table>',
    );
    expect(container.querySelector("h1")?.textContent).toBe("事项");
    expect(container.querySelector("td.pending code")?.textContent).toBe("T1");
  });

  it("turns scripts, images, handlers and foreign links into inert text or nothing", () => {
    const { container } = mount(
      [
        "<script>window.__pwned = 1</script>",
        '<img src=x onerror="window.__pwned = 2">',
        '<p onclick="window.__pwned = 3" style="position:fixed" class="ok bad&quot; onmouseover=&quot;x">text</p>',
        '<a href="javascript:window.__pwned=4">js</a>',
        '<a href="https://evil.example/">out</a>',
        '<iframe src="https://evil.example/"></iframe>',
        '<form action="https://evil.example/"><input name=x></form>',
      ].join(""),
    );
    expect(container.querySelector("script, img, iframe, form, input")).toBeNull();
    expect(container.querySelector("p")?.getAttributeNames()).toEqual(["class"]);
    expect(container.querySelector("p")?.className).toBe("ok");
    for (const anchor of container.querySelectorAll("a")) {
      expect(anchor.hasAttribute("href")).toBe(false);
      expect(anchor.hasAttribute("data-nexus-route")).toBe(false);
    }
    // oxlint-disable-next-line no-underscore-dangle -- probes the global the XSS payloads above would set.
    expect((window as unknown as { __pwned?: number }).__pwned).toBeUndefined();
  });

  it("renders escaped markup as text, never as elements", () => {
    const { container } = mount("<p>&lt;img src=x onerror=alert(1)&gt;</p>");
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("p")?.textContent).toBe("<img src=x onerror=alert(1)>");
  });

  it("rewrites placeholder links into host links and navigates on a plain click", () => {
    const { container, navigate } = mount(
      `<a href="${NAV_BASE}/tasks/T1ABC"><code>T1ABC</code></a>`,
    );
    const anchor = container.querySelector("a") as HTMLAnchorElement;
    expect(anchor.getAttribute("href")).toBe("/nexus?route=task");
    const click = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
    anchor.querySelector("code")?.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    expect(navigate).toHaveBeenCalledWith({ view: "task", taskId: "T1ABC" });
  });

  it("leaves modified clicks to the browser and stops listening after dispose", () => {
    const { container, navigate, dispose } = mount(`<a href="${NAV_BASE}/receipts">r</a>`);
    const anchor = container.querySelector("a") as HTMLAnchorElement;
    anchor.dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true, ctrlKey: true }),
    );
    expect(navigate).not.toHaveBeenCalled();
    dispose();
    anchor.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    expect(navigate).not.toHaveBeenCalled();
  });
});

describe("action markers", () => {
  it("keeps a known marker as an inert button and reports it on click", () => {
    const container = document.createElement("div");
    document.body.append(container);
    const onAction = vi.fn();
    mountSanitized(
      container,
      '<button type="submit" class="nx-btn" data-nx-act="decision" data-nx-id="DEC1" onclick="x()" formaction="https://evil.example/">go</button>',
      hrefOf,
      vi.fn(),
      onAction,
    );
    const button = container.querySelector("button") as HTMLButtonElement;
    expect(button.getAttributeNames().toSorted()).toEqual([
      "class",
      "data-nx-act",
      "data-nx-id",
      "type",
    ]);
    expect(button.getAttribute("type")).toBe("button");
    button.click();
    expect(onAction).toHaveBeenCalledWith({ kind: "decision", id: "DEC1" });
  });

  it("reports a claim-retract marker with the claim id, and refuses one without an id", () => {
    const container = document.createElement("div");
    document.body.append(container);
    const onAction = vi.fn();
    mountSanitized(
      container,
      '<button data-nx-act="claim-retract" data-nx-id="CLM01ABC">r</button><button data-nx-act="claim-retract">x</button>',
      hrefOf,
      vi.fn(),
      onAction,
    );
    const buttons = container.querySelectorAll("button");
    expect(buttons).toHaveLength(1);
    (buttons[0] as HTMLButtonElement).click();
    expect(onAction).toHaveBeenCalledWith({ kind: "claim-retract", id: "CLM01ABC" });
  });

  it("turns forged or malformed markers into plain text", () => {
    const container = document.createElement("div");
    document.body.append(container);
    const onAction = vi.fn();
    mountSanitized(
      container,
      [
        '<button data-nx-act="delete-everything" data-nx-id="X1">a</button>',
        '<button data-nx-act="decision" data-nx-id="../etc">b</button>',
        '<button data-nx-act="watch-cancel">c</button>',
        "<button>d</button>",
      ].join(""),
      hrefOf,
      vi.fn(),
      onAction,
    );
    expect(container.querySelector("button")).toBeNull();
    expect(container.textContent).toBe("abcd");
    expect(onAction).not.toHaveBeenCalled();
  });

  it("needs no id for the new-preference marker, and ignores clicks without a handler", () => {
    const container = document.createElement("div");
    document.body.append(container);
    const onAction = vi.fn();
    mountSanitized(
      container,
      '<button data-nx-act="pref-new" data-nx-id="new">n</button>',
      hrefOf,
      vi.fn(),
      onAction,
    );
    (container.querySelector("button") as HTMLButtonElement).click();
    expect(onAction).toHaveBeenCalledWith({ kind: "pref-new" });
    const bare = document.createElement("div");
    document.body.append(bare);
    mountSanitized(
      bare,
      '<button data-nx-act="decision" data-nx-id="D1">x</button>',
      hrefOf,
      vi.fn(),
    );
    expect(() => (bare.querySelector("button") as HTMLButtonElement).click()).not.toThrow();
  });

  it("turns the file markers into actions and drops forged ones", () => {
    const container = document.createElement("div");
    document.body.append(container);
    const onAction = vi.fn();
    mountSanitized(
      container,
      [
        '<button data-nx-act="file-new" data-nx-id="new">u</button>',
        '<button data-nx-act="file-import" data-nx-id="new">i</button>',
        '<button data-nx-act="file-search" data-nx-id="new">s</button>',
        '<button data-nx-act="file-open" data-nx-id="F1ABC">o</button>',
        '<button data-nx-act="file-open" data-nx-id="../x">bad</button>',
        '<button data-nx-act="file-open">bare</button>',
        '<button data-nx-act="file-download" data-nx-id="F1ABC">d</button>',
        '<button data-nx-act="file-download" data-nx-id="../x">bad</button>',
        '<button data-nx-act="file-download">bare</button>',
      ].join(""),
      hrefOf,
      vi.fn(),
      onAction,
    );
    const buttons = Array.from(container.querySelectorAll("button"));
    expect(buttons).toHaveLength(5);
    for (const button of buttons) {
      button.click();
    }
    expect(onAction.mock.calls.map((call) => call[0])).toEqual([
      { kind: "file-new" },
      { kind: "file-import" },
      { kind: "file-search" },
      { kind: "file-open", id: "F1ABC" },
      { kind: "file-download", id: "F1ABC" },
    ]);
  });
});

describe("goal action markers", () => {
  it("reports every goal marker with its id, and the menu marker without one", () => {
    const container = document.createElement("div");
    document.body.append(container);
    const onAction = vi.fn();
    const acts = [
      "goal-create",
      "goal-open",
      "goal-pending",
      "goal-check",
      "goal-approve",
      "goal-reject",
      "goal-up",
      "goal-down",
    ];
    mountSanitized(
      container,
      acts.map((act) => `<button data-nx-act="${act}" data-nx-id="G1ABC">x</button>`).join("") +
        '<button data-nx-act="goal-menu">m</button>' +
        '<button data-nx-act="goal-open" data-nx-id="../etc">bad</button>',
      hrefOf,
      vi.fn(),
      onAction,
    );
    const buttons = Array.from(container.querySelectorAll("button"));
    expect(buttons).toHaveLength(acts.length + 1);
    for (const button of buttons) {
      button.click();
    }
    expect(onAction.mock.calls.map(([action]) => action)).toEqual([
      ...acts.map((act) => ({ kind: act, id: "G1ABC" })),
      { kind: "goal-menu" },
    ]);
    expect(container.textContent).toContain("bad");
  });
});

describe("work action markers", () => {
  it("keeps the new-work action without requiring an existing work id", () => {
    const onAction = vi.fn();
    const container = document.createElement("div");
    document.body.append(container);
    mountSanitized(
      container,
      '<button data-nx-act="work-new">new</button>',
      hrefOf,
      vi.fn(),
      onAction,
    );
    container.querySelector<HTMLButtonElement>("button")?.click();
    expect(onAction).toHaveBeenCalledWith({ kind: "work-new" });
  });

  it("passes the work buttons with their ids and refuses unknown or malformed ones", () => {
    const onAction = vi.fn();
    const container = document.createElement("div");
    document.body.append(container);
    mountSanitized(
      container,
      [
        ...[
          "pause",
          "resume",
          "stop",
          "endpartial",
          "reopen",
          "rename",
          "hide",
          "archive",
          "delete",
        ].map((act) => `<button data-nx-act="work-${act}" data-nx-id="w_T1">${act}</button>`),
        '<button data-nx-act="work-pause">no id</button>',
        '<button data-nx-act="work-pause" data-nx-id="../x">bad id</button>',
        '<button data-nx-act="work-explode" data-nx-id="w_T1">unknown</button>',
        '<button data-nx-act="work-search">the search box is a page-built form now</button>',
      ].join(""),
      hrefOf,
      vi.fn(),
      onAction,
    );
    const buttons = Array.from(container.querySelectorAll("button"));
    expect(buttons).toHaveLength(9);
    for (const button of buttons) {
      button.click();
    }
    expect(onAction.mock.calls.map(([action]) => action)).toEqual(
      [
        "pause",
        "resume",
        "stop",
        "endpartial",
        "reopen",
        "rename",
        "hide",
        "archive",
        "delete",
      ].map((act) => ({ kind: `work-${act}`, id: "w_T1" })),
    );
    expect(container.textContent).toContain("no id");
    expect(container.textContent).toContain("unknown");
  });
});

describe("commitment action markers", () => {
  it("passes the commitment buttons with their ids and refuses unknown or malformed ones", () => {
    const onAction = vi.fn();
    const container = document.createElement("div");
    document.body.append(container);
    mountSanitized(
      container,
      [
        ...["new", "edit", "comm", "accept", "resolve", "cancel", "restore", "reopen", "role"].map(
          (act) => `<button data-nx-act="cm-${act}" data-nx-id="cm_ab12CD34ef">${act}</button>`,
        ),
        '<button data-nx-act="cm-resolve">no id</button>',
        '<button data-nx-act="cm-resolve" data-nx-id="../x">bad id</button>',
        '<button data-nx-act="cm-verify" data-nx-id="cm_a">unknown</button>',
      ].join(""),
      hrefOf,
      vi.fn(),
      onAction,
    );
    const buttons = Array.from(container.querySelectorAll("button"));
    expect(buttons).toHaveLength(9);
    for (const button of buttons) {
      button.click();
    }
    expect(onAction.mock.calls.map(([action]) => action)).toEqual(
      ["new", "edit", "comm", "accept", "resolve", "cancel", "restore", "reopen", "role"].map(
        (act) => ({ kind: `cm-${act}`, id: "cm_ab12CD34ef" }),
      ),
    );
    expect(container.textContent).toContain("no id");
    expect(container.textContent).toContain("unknown");
  });

  it("reports the people markers; adding a person needs no id, every other one does", () => {
    const container = document.createElement("div");
    document.body.append(container);
    const onAction = vi.fn();
    mountSanitized(
      container,
      [
        '<button data-nx-act="pp-new">add</button>',
        ...[
          "edit",
          "confirm",
          "contact",
          "cdel",
          "off",
          "on",
          "record",
          "claim",
          "merge",
          "notperson",
          "undismiss",
        ].map(
          (act) => `<button data-nx-act="pp-${act}" data-nx-id="cp_ab12CD34ef">${act}</button>`,
        ),
        '<button data-nx-act="cm-attach" data-nx-id="cm_ab12CD34ef">attach</button>',
        '<button data-nx-act="pp-off">no id</button>',
        '<button data-nx-act="pp-off" data-nx-id="../x">bad id</button>',
        '<button data-nx-act="pp-bogus" data-nx-id="cp_a">unknown</button>',
      ].join(""),
      hrefOf,
      vi.fn(),
      onAction,
    );
    const buttons = Array.from(container.querySelectorAll("button"));
    expect(buttons).toHaveLength(13);
    for (const button of buttons) {
      button.click();
    }
    expect(onAction.mock.calls.map(([action]) => action)).toEqual([
      { kind: "pp-new" },
      ...[
        "edit",
        "confirm",
        "contact",
        "cdel",
        "off",
        "on",
        "record",
        "claim",
        "merge",
        "notperson",
        "undismiss",
      ].map((act) => ({
        kind: `pp-${act}`,
        id: "cp_ab12CD34ef",
      })),
      { kind: "cm-attach", id: "cm_ab12CD34ef" },
    ]);
    expect(container.textContent).toContain("no id");
    expect(container.textContent).toContain("unknown");
  });
});
