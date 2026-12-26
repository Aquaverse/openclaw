import { it, expect, vi } from "vitest";
import { createChannelTestPluginBase } from "../../test-utils/channel-plugins.js";
import { resolveMessageTarget } from "./message-action-routing.js";
it("resolves a read target via the live directory when configured names are only partial matches", async () => {
  const listGroupsLive = vi.fn(async () => [
    { kind: "group" as const, id: "channel:C222", name: "release-notes" },
  ]);
  const plugin = {
    ...createChannelTestPluginBase({
      id: "slack",
      label: "Slack",
      capabilities: { chatTypes: ["group"] },
    }),
    directory: {
      listGroups: async () => [
        { kind: "group" as const, id: "channel:C111", name: "release-notes-old" },
      ],
      listGroupsLive,
    },
    messaging: { targetResolver: { looksLikeId: () => true } },
  };
  const args = { to: "#release-notes" };
  await resolveMessageTarget({
    cfg: {},
    channel: "slack",
    action: "read",
    accountId: "work",
    args,
    plugin,
  });
  expect(args.to).toBe("channel:C222");
  expect(listGroupsLive).toHaveBeenCalledWith(
    expect.objectContaining({ accountId: "work", query: "release-notes" }),
  );
});
