import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { desktopGatewayLog } from "./desktop-gateway-log.js";

it("rotates only the launchd gateway sink at local midnight without restarting", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gateway-days-"));
  const fd = fs.openSync(path.join(dir, "gateway-askpepio.log"), "a");
  try {
    const env = {
      OPENCLAW_PRODUCT_LOG_DIR: dir,
      OPENCLAW_LOG_PREFIX: "gateway-askpepio",
      OPENCLAW_LAUNCHD_LABEL: "ai.pepio",
    };
    expect(desktopGatewayLog(env, fd, -1)).toBeUndefined();
    expect(desktopGatewayLog({ ...env, OPENCLAW_LAUNCHD_LABEL: "other" }, fd, fd)).toBeUndefined();
    const log = desktopGatewayLog(env, fd, fd);
    expect(log?.("before", new Date(2026, 11, 28, 23, 59, 59))).toBe(true);
    expect(log?.("after", new Date(2026, 11, 29))).toBe(true);
    expect(log?.("more", new Date(2026, 11, 29))).toBe(true);
    expect(fs.readFileSync(path.join(dir, "gateway-askpepio-2026-12-28.log"), "utf8")).toBe(
      "before\n",
    );
    expect(fs.readFileSync(path.join(dir, "gateway-askpepio-2026-12-29.log"), "utf8")).toBe(
      "after\nmore\n",
    );
    fs.symlinkSync(
      path.join(dir, "gateway-askpepio.log"),
      path.join(dir, "gateway-askpepio-2026-12-30.log"),
    );
    expect(log?.("fallback", new Date(2026, 11, 30))).toBe(false);
    expect(fs.fstatSync(fd).size).toBe(0);
  } finally {
    fs.closeSync(fd);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
