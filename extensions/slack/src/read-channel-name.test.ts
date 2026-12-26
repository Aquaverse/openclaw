import { expect, it, vi } from "vitest";
import { createInvokeSpy, dispatch } from "./message-action-dispatch.test-support.js";
import { resolveSlackChannelAllowlist } from "./resolve-channels.js";
vi.mock("./resolve-channels.js", () => ({ resolveSlackChannelAllowlist: vi.fn() }));
const read = (invoke: ReturnType<typeof createInvokeSpy>) =>
  dispatch(invoke, {
    channel: "slack",
    action: "read",
    accountId: "work",
    cfg: {
      channels: {
        slack: {
          accounts: { work: { botToken: "work-token" }, personal: { botToken: "other-token" } },
        },
      },
    },
    params: { to: "#release-notes", limit: 2 },
  });
it("resolves a name using the selected account before the guarded history action", async () => {
  const invoke = createInvokeSpy();
  vi.mocked(resolveSlackChannelAllowlist).mockResolvedValueOnce([
    { input: "#release-notes", resolved: true, id: "C123456789" },
  ]);
  await read(invoke);
  expect(resolveSlackChannelAllowlist).toHaveBeenCalledWith({
    token: "work-token",
    entries: ["#release-notes"],
  });
  expect(invoke.mock.calls[0]?.[0]).toMatchObject({
    action: "readMessages",
    accountId: "work",
    channelId: "C123456789",
    limit: 2,
  });
});
it("does not read another channel after a miss", async () => {
  const invoke = createInvokeSpy();
  vi.mocked(resolveSlackChannelAllowlist).mockResolvedValueOnce([]);
  await expect(read(invoke)).rejects.toThrow(/channel ID/);
  expect(invoke).not.toHaveBeenCalled();
});
it("names the missing emoji scope", async () => {
  const invoke = createInvokeSpy();
  invoke.mockRejectedValueOnce(
    Object.assign(new Error("missing_scope"), { data: { error: "missing_scope" } }),
  );
  await expect(
    dispatch(invoke, { channel: "slack", action: "emoji-list", params: {}, cfg: {} }),
  ).rejects.toThrow("emoji:read");
});
