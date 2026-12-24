import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { withTempDir } from "../test-utils/temp-dir.js";
import {
  isLegacyRollingLogFilePath,
  isSameRollingLogFileFamily,
  resolveConfiguredLogFilePath,
  resolveRollingLogFilePathForDate,
} from "./log-file-path.js";
import { prepareFileLogTarget } from "./logger-file-io.js";

const date = new Date(2026, 6, 22, 12, 0, 0);

describe("resolveConfiguredLogFilePath", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(date);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  const resolveForProfile = (profile?: string) => {
    vi.stubEnv("OPENCLAW_PROFILE", profile);
    return resolveConfiguredLogFilePath();
  };

  it.each([
    [undefined, "openclaw"],
    ["Default", "openclaw"],
    ["dev", "openclaw-dev"],
    ["QA_Profile", "openclaw--1q-1a-0-1profile"],
  ])("uses the %s profile filename", async (profile, prefix) => {
    expect(path.basename(await resolveForProfile(profile))).toBe(`${prefix}-2026-07-22.log`);
  });

  it.each([
    ["qa-profile", "openclaw-qa--profile-2026-07-22.log"],
    ["-1q-1a-0-1profile", undefined],
  ])("keeps QA_Profile distinct from %s", async (profile, expected) => {
    const other = await resolveForProfile(profile);
    expect(await resolveForProfile("QA_Profile")).not.toBe(other);
    if (expected) {
      expect(path.basename(other)).toBe(expected);
    }
  });

  it("brands only the AskPepio nexus profile and respects custom paths", async () => {
    await withTempDir("pepio-log-", async (root) => {
      vi.stubEnv("OPENCLAW_STATE_DIR", root);
      vi.stubEnv("OPENCLAW_PRODUCT_DISPLAY_NAME", undefined);
      expect(path.basename(await resolveForProfile("nexus"))).toBe("openclaw-nexus-2026-07-22.log");
      vi.stubEnv("OPENCLAW_PRODUCT_DISPLAY_NAME", "Ask Pepio");
      expect(path.basename(await resolveForProfile("nexus"))).toBe("askpepio-2026-07-22.log");
      expect(await resolveConfiguredLogFilePath({ logging: { file: "custom.log" } })).toBe(
        "custom.log",
      );
      expect(path.basename(await resolveForProfile("dev"))).toBe("openclaw-dev-2026-07-22.log");
    });
  });

  it("bounds direct environment profiles that exceed the CLI length contract", async () => {
    const first = await resolveForProfile("A".repeat(80));
    const second = await resolveForProfile("B".repeat(80));

    expect(path.basename(first)).toMatch(/^openclaw--3[a-f0-9]{64}-2026-07-22\.log$/u);
    expect(path.basename(first).length).toBeLessThanOrEqual(255);
    expect(first).not.toBe(second);
  });

  it("preserves an explicit logging.file override", async () => {
    vi.stubEnv("OPENCLAW_PROFILE", "dev");
    expect(
      await resolveConfiguredLogFilePath({ logging: { file: "/var/log/openclaw/custom.log" } }),
    ).toBe("/var/log/openclaw/custom.log");
  });

  it("isolates default logs with the state directory even without a named profile", async () => {
    await withTempDir("openclaw-log-isolation-", async (root) => {
      vi.stubEnv("OPENCLAW_PROFILE", undefined);
      const files: string[] = [];
      for (const name of ["production", "test-harness"]) {
        const stateDir = path.join(root, name);
        vi.stubEnv("OPENCLAW_STATE_DIR", stateDir);
        const file = await resolveConfiguredLogFilePath();
        expect(file.startsWith(`${stateDir}${path.sep}`)).toBe(true);
        expect(await resolveConfiguredLogFilePath()).toBe(file);
        files.push(file);
      }
      expect(files[0]).not.toBe(files[1]);
    });
  });
});

it.each([
  ["askpepio-2026-07-22.log", "askpepio-2026-07-23.log"],
  ["openclaw-dev-2026-07-22.log", "openclaw-dev-2026-07-23.log"],
  ["openclaw-YYYY-MM-DD.log", "openclaw-2026-07-23.log"],
])("advances %s while preserving its family", (before, after) => {
  expect(
    resolveRollingLogFilePathForDate(`/tmp/openclaw/${before}`, new Date(2026, 6, 23, 12)),
  ).toBe(`/tmp/openclaw/${after}`);
});

it("keeps default and named profile fallback families separate", () => {
  expect(
    isSameRollingLogFileFamily("openclaw-dev-2026-07-22.log", "openclaw-dev-2026-07-21.log"),
  ).toBe(true);
  expect(isSameRollingLogFileFamily("openclaw-dev-2026-07-22.log", "openclaw-2026-07-22.log")).toBe(
    false,
  );
});

it("keeps legacy explicit dated paths rolling without broadening the override contract", () => {
  expect(isLegacyRollingLogFilePath("openclaw-2026-07-22.log")).toBe(true);
  expect(isLegacyRollingLogFilePath("openclaw-YYYY-MM-DD.log")).toBe(true);
  expect(isLegacyRollingLogFilePath("openclaw-dev-2026-07-22.log")).toBe(false);
  expect(isLegacyRollingLogFilePath("openclaw-configured.log")).toBe(false);
});

it("prunes expired AskPepio rolls only for the branded logger and preserves other files", async () => {
  await withTempDir("pepio-prune-", async (root) => {
    const old = "askpepio-2026-01-01.1.log";
    const other = "askpepio-installer-postinstall.log";
    for (const name of [old, other]) {
      const file = path.join(root, name);
      await fs.writeFile(file, "old");
      await fs.utimes(file, 1, 1);
    }
    prepareFileLogTarget(path.join(root, "openclaw-dev-2026-01-03.log"), true);
    expect(await fs.readdir(root)).toContain(old);
    prepareFileLogTarget(path.join(root, "askpepio-2026-01-03.log"), true);
    expect(await fs.readdir(root)).toEqual([other]);
  });
});

it("keeps ten days of AskPepio daily logs and archives without extending generic retention", async () => {
  await withTempDir("pepio-retention-", async (root) => {
    const now = new Date("2026-12-24T12:00:00Z");
    const clock = vi.spyOn(Date, "now").mockReturnValue(now.getTime());
    try {
      for (const [name, days] of [
        ["askpepio-2026-12-14.1.log", 10],
        ["askpepio-2026-12-22.log", 2],
        ["askpepio-2026-12-13.log", 11],
        ["openclaw-dev-2026-12-22.log", 2],
      ] as const) {
        const file = path.join(root, name);
        await fs.writeFile(file, "");
        const modified = new Date(now.getTime() - days * 86_400_000);
        await fs.utimes(file, modified, modified);
      }
      prepareFileLogTarget(path.join(root, "askpepio-2026-12-24.log"), true);
      expect((await fs.readdir(root)).toSorted()).toEqual([
        "askpepio-2026-12-14.1.log",
        "askpepio-2026-12-22.log",
      ]);
    } finally {
      clock.mockRestore();
    }
  });
});
