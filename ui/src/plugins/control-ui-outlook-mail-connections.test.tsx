/* @vitest-environment jsdom */

import { expect, it, vi } from "vitest";
import { mountSolid } from "../test-helpers/mount-solid.ts";
import {
  OutlookMailConnectionsDialog,
  type OutlookMailConnectionsController,
} from "./control-ui-outlook-mail-connections.tsx";

const copy = {
  outlookMail: "Outlook Mail",
  outlookMailDescription: "Connect Outlook Mail",
  outlookMailAddAccount: "Add Outlook account",
  outlookMailPermissionsDescription: "Manage Microsoft access.",
  outlookMailReadPermissions: "Read permissions",
  outlookMailWritePermissions: "Write and delete permissions",
  outlookMailAccessMessagesAction: "Access messages",
  outlookMailSearchMessagesAction: "Search messages",
  outlookMailDeleteEmailsAction: "Move emails to Deleted Items",
  outlookMailMarkReadAction: "Mark as read or unread",
  outlookMailSendAction: "Send emails",
  outlookMailPolicyAllow: "Always allow",
  outlookMailPolicyAsk: "Ask every time",
  outlookMailPolicyDeny: "Deny",
  outlookMailExecutionPolicy: "Execution policy",
  outlookMailMicrosoftAccess: "Microsoft access",
  outlookMailAuthorized: "Microsoft authorized",
  outlookMailNeedsAdditionalAccess: "Needs additional Microsoft access",
  outlookMailAddAccess: "Add access",
  disconnect: "Disconnect…",
  disconnectAll: "Disconnect all accounts",
};

it("shows multiple accounts and updates the local send policy without OAuth", async () => {
  const accounts = () => [
    {
      accountId: "first",
      email: "first@outlook.com",
      connectedAt: 1,
      updatedAt: 1,
      permissions: { readWrite: true, send: true },
      actionPolicies: {
        accessMessages: "allow" as const,
        searchMessages: "allow" as const,
        deleteEmails: "allow" as const,
        markRead: "allow" as const,
        send: "ask" as const,
      },
    },
    {
      accountId: "second",
      email: "second@outlook.com",
      connectedAt: 2,
      updatedAt: 2,
      permissions: { readWrite: true, send: true },
      actionPolicies: {
        accessMessages: "allow" as const,
        searchMessages: "allow" as const,
        deleteEmails: "allow" as const,
        markRead: "allow" as const,
        send: "ask" as const,
      },
    },
  ];
  const busy = () => false;
  const error = () => null;
  const authorize = vi.fn(async () => undefined);
  const updateActionPolicy = vi.fn(async () => undefined);
  const controller: OutlookMailConnectionsController = {
    accounts,
    available: () => true,
    busy,
    error,
    cancelAuthorization() {},
    refresh: async () => undefined,
    authorize,
    updateActionPolicy,
    disconnectAccount: async () => undefined,
    disconnectAll: async () => undefined,
    dispose() {},
  };
  const view = mountSolid(() => (
    <OutlookMailConnectionsDialog
      controller={controller}
      copy={copy}
      disconnecting={false}
      confirmDisconnect={(_key, _title, disconnect) => disconnect()}
    />
  ));

  expect(view.container.textContent).toContain("first@outlook.com");
  expect(view.container.textContent).toContain("second@outlook.com");
  const sendPolicy = view.container.querySelector<HTMLSelectElement>(
    '[data-outlook-permission="send"] select',
  );
  if (!sendPolicy) {
    throw new Error("missing Outlook send policy selector");
  }
  sendPolicy.value = "allow";
  sendPolicy.dispatchEvent(new Event("change", { bubbles: true }));

  await vi.waitFor(() =>
    expect(updateActionPolicy).toHaveBeenCalledWith(
      expect.objectContaining({ accountId: "first" }),
      "send",
      "allow",
    ),
  );
  expect(authorize).not.toHaveBeenCalled();
  view.unmount();
});
