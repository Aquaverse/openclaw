/* @vitest-environment jsdom */

import { expect, it, vi } from "vitest";
import { mountSolid } from "../test-helpers/mount-solid.ts";
import { appsConnectionsTestCopy as copy } from "./control-ui-apps-connections.test-fixtures.ts";
import {
  createGoogleWorkspaceConnectionsController,
  GoogleWorkspaceConnectionDialog,
} from "./control-ui-google-workspace-connections.tsx";

const request = vi.hoisted(() => vi.fn());
vi.mock("../lib/reactive/context.ts", () => ({
  useApplication: () => ({ gateway: { snapshot: { client: { request } } } }),
}));
vi.mock("../lib/gateway-methods.ts", () => ({ canCallGatewayMethod: () => true }));
vi.mock("../app/native-link-routing.ts", () => ({
  hasNativeExternalLink: () => true,
  postNativeExternalLink: () => true,
}));

it("distinguishes first connection from a single Sheets grant and allows cancelling the wait", async () => {
  const sheets = {
    service: "sheets",
    email: "demo@example.com",
    googleAuthorized: false,
    actionPolicies: {},
  };
  request.mockImplementation(async (method: string) => {
    if (method.endsWith(".get")) {
      return { connections: { sheets: { ...sheets } } };
    }
    if (method.endsWith(".status")) {
      return { state: "connected", connection: sheets };
    }
    if (method.endsWith(".begin")) {
      return {
        flowId: "example",
        expiresAt: Date.now() + 60000,
        authorizationUrl: "https://example.org",
      };
    }
    return {};
  });
  let controller!: ReturnType<typeof createGoogleWorkspaceConnectionsController>;
  const view = mountSolid(() => {
    controller = createGoogleWorkspaceConnectionsController(() => "Offline");
    return (
      <GoogleWorkspaceConnectionDialog
        service="sheets"
        controller={controller}
        copy={copy}
        disconnecting={false}
        confirmDisconnect={() => Promise.resolve()}
      />
    );
  });
  try {
    const text = () => view.container.textContent;
    const first = text();
    await controller.refresh();
    await vi.waitFor(() => expect(text()).toContain(sheets.email));
    const buttons = (label: string) =>
      Array.from(view.container.querySelectorAll("button")).filter(
        (b) => b.textContent?.trim() === label,
      );
    const button = (label: string) => {
      const [match] = buttons(label);
      if (!match) {
        throw new Error(`Missing button: ${label}`);
      }
      return match;
    };
    expect(buttons("Add access")).toHaveLength(1);
    expect(first).toContain("checkbox");
    expect(text()).toContain("same Google account");
    const select = view.container.querySelector("select")!;
    select.value = "ask";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    await vi.waitFor(() =>
      expect(request).toHaveBeenCalledWith(
        "googleWorkspace.services.policy.update",
        expect.anything(),
      ),
    );
    expect(request).not.toHaveBeenCalledWith(
      "googleWorkspace.services.authorize.begin",
      expect.anything(),
    );
    await vi.waitFor(() => expect(button("Add access").disabled).toBe(false));
    button("Add access").click();
    await vi.waitFor(() => expect(text()).toContain("Waiting for Google"));
    button("Cancel authorization").click();
    await vi.waitFor(() => expect(button("Add access").disabled).toBe(false));
    expect(request).toHaveBeenCalledWith("googleWorkspace.services.authorize.cancel", {
      flowId: "example",
    });
    button("Add access").click();
    await vi.waitFor(() => expect(text()).toContain(copy.googleSkipped), { timeout: 3000 });
    expect(button("Add access").disabled).toBe(false);
    sheets.googleAuthorized = true;
    button("Add access").click();
    await vi.waitFor(() => expect(text()).toContain(copy.gmailAuthorized), { timeout: 3000 });
    expect(buttons("Add access")).toHaveLength(0);
    expect(text()).not.toContain(copy.googleSkipped);
  } finally {
    controller.dispose();
    view.unmount();
  }
});

it("explains policy rejection without telling users to repeat authorization", async () => {
  request.mockImplementation(async (method: string) =>
    method.endsWith(".begin")
      ? { flowId: "denied", expiresAt: Date.now() + 60000, authorizationUrl: "https://example.org" }
      : { state: "failed", error: "admin_policy_enforced" },
  );
  let controller!: ReturnType<typeof createGoogleWorkspaceConnectionsController>;
  const view = mountSolid(() => {
    controller = createGoogleWorkspaceConnectionsController(() => "Offline");
    return (
      <GoogleWorkspaceConnectionDialog
        service="sheets"
        controller={controller}
        copy={copy}
        disconnecting={false}
        confirmDisconnect={() => Promise.resolve()}
      />
    );
  });
  try {
    await controller.authorize("sheets");
    await vi.waitFor(() =>
      expect(view.container.textContent).toContain("Google Workspace administrator"),
    );
    expect(view.container.textContent).not.toContain("admin_policy_enforced");
  } finally {
    controller.dispose();
    view.unmount();
  }
});
