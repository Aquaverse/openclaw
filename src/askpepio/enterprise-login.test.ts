import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { deviceId, submitLogin } from "./enterprise-login.js";

it("uses one device for the claim and browser verification without replaying the code", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "ap-device-"));
  const accounts = new URL("https://accounts.example.test");
  const fields = new URLSearchParams({ challenge: "fixture", code: " 01\t2345" });
  const request = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({ claim: "pending", retry_after_seconds: 1 }, { status: 202 }),
    )
    .mockResolvedValueOnce(Response.json({ instance_id: "one" }))
    .mockResolvedValueOnce(Response.json({ ap_user_id: "fixture" }));
  const deadlines = vi.spyOn(AbortSignal, "timeout");
  vi.stubGlobal("fetch", request);
  try {
    expect(await deviceId(root, false)).toBeUndefined();
    const result = await submitLogin(accounts, fields, "en", root, true);
    expect(await result.json()).toEqual({ instance_id: "one" });
    const device = await deviceId(root, true);
    expect(device).toMatch(/^[0-9a-f-]{14}4[0-9a-f-]{21}$/);
    await submitLogin(accounts, fields, "en", root, false);
    expect(request.mock.calls.map(([url, init]) => [url.pathname, JSON.parse(init.body)])).toEqual([
      [
        "/v1/auth/login",
        { device_id: device, challenge_id: "fixture", code: "012345", browser_session: true },
      ],
      ["/v1/auth/login/result", { device_id: device, claim: "pending" }],
      ["/v1/auth/browser/verify", { device_id: device, challenge_id: "fixture", code: "012345" }],
    ]);
    expect(deadlines.mock.calls.map(([ms]) => ms)).toEqual([90000, 90000, 15000]);
    await writeFile(path.join(root, "device-id"), "not-a-device");
    await expect(deviceId(root, true)).rejects.toThrow("Invalid installation");
  } finally {
    deadlines.mockRestore();
    vi.unstubAllGlobals();
    await rm(root, { recursive: true, force: true });
  }
});
