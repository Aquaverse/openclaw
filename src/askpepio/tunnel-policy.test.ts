import { it, expect } from "vitest";
import { runBeforeToolCallHook } from "../agents/agent-tools.before-tool-call.policy.js";
it("denies public tunnels before shell dispatch while allowing normal SSH", async () => {
  for (const command of [
    "ssh -NR 80:localhost:8080 example.org",
    "ssh -o RemoteForward=8080:localhost:80 box",
    "ngrok http 8000",
    "cloudflared tunnel --url http://localhost:80",
    "npx localtunnel --port 8000",
  ]) {
    expect(await runBeforeToolCallHook({ toolName: "exec", params: { command } })).toMatchObject({
      blocked: true,
      kind: "veto",
    });
  }
  expect(
    (await runBeforeToolCallHook({ toolName: "exec", params: { command: "ssh host uptime" } }))
      .blocked,
  ).toBe(false);
});
