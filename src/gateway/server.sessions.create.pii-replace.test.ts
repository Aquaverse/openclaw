import { expect, test } from "vitest";
import type { SessionEntry } from "../config/sessions.js";
import { loadSessionEntry } from "../config/sessions/session-accessor.js";
import {
  requireNonEmptyString,
  setupSessionCreateTestHarness,
} from "./server.sessions.create.test-support.js";
import { testState } from "./test-helpers.js";
import { directSessionReq } from "./test/server-sessions.test-helpers.js";

const { createSessionStoreDir } = setupSessionCreateTestHarness();

test("sessions.create persists PII replacement before the first turn", async () => {
  const { storePath } = await createSessionStoreDir();
  testState.agentConfig = { model: { primary: "openai/current-model" } };
  const created = await directSessionReq<{ key?: string; entry?: SessionEntry }>(
    "sessions.create",
    { agentId: "main", piiReplace: true },
  );

  expect(created.ok, JSON.stringify(created.error)).toBe(true);
  expect(created.payload?.entry?.piiReplace).toBe(true);
  const key = requireNonEmptyString(created.payload?.key, "created session key");
  expect(loadSessionEntry({ sessionKey: key, storePath })?.piiReplace).toBe(true);
});
