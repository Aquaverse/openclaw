import { expect, test } from "vitest";
import type { SessionEntry } from "../config/sessions.js";
import { loadSessionEntry } from "../config/sessions/session-accessor.js";
import {
  requireNonEmptyString,
  setupSessionCreateTestHarness,
} from "./server.sessions.create.test-support.js";
import type { SessionsListResult } from "./session-utils.types.js";
import { testState } from "./test-helpers.js";
import { directSessionReq } from "./test/server-sessions.test-helpers.js";

const { createSessionStoreDir } = setupSessionCreateTestHarness();

test("sessions.create persists a PII scope before the first turn and lists later changes", async () => {
  const { storePath } = await createSessionStoreDir();
  testState.agentConfig = { model: { primary: "openai/current-model" } };
  const created = await directSessionReq<{ key?: string; entry?: SessionEntry }>(
    "sessions.create",
    { agentId: "main", piiReplace: "body", piiShowReplacements: true },
  );

  expect(created.ok, JSON.stringify(created.error)).toBe(true);
  expect(created.payload?.entry?.piiReplace).toBe("body");
  const key = requireNonEmptyString(created.payload?.key, "created session key");
  expect(loadSessionEntry({ sessionKey: key, storePath })?.piiReplace).toBe("body");

  expect(loadSessionEntry({ sessionKey: key, storePath })?.piiShowReplacements).toBe(true);
  const patched = await directSessionReq("sessions.patch", {
    key,
    piiReplace: "attachments",
    piiShowReplacements: false,
  });
  expect(patched.ok, JSON.stringify(patched.error)).toBe(true);
  expect(loadSessionEntry({ sessionKey: key, storePath })?.piiReplace).toBe("attachments");
  const listed = await directSessionReq<SessionsListResult>("sessions.list", { agentId: "main" });
  expect(listed.ok, JSON.stringify(listed.error)).toBe(true);
  expect(listed.payload?.sessions.find((row) => row.key === key)?.piiReplace).toBe("attachments");

  expect(listed.payload?.sessions.find((row) => row.key === key)?.piiShowReplacements).toBe(false);
  const cleared = await directSessionReq("sessions.patch", {
    key,
    piiReplace: null,
    piiShowReplacements: null,
  });
  expect(cleared.ok, JSON.stringify(cleared.error)).toBe(true);
  expect(loadSessionEntry({ sessionKey: key, storePath })).not.toHaveProperty("piiReplace");
  expect(loadSessionEntry({ sessionKey: key, storePath })).not.toHaveProperty(
    "piiShowReplacements",
  );
});
