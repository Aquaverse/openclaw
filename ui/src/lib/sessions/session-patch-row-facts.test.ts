import { expect, it } from "vitest";
import { projectSessionPatchRowFields } from "./session-patch-row-facts.ts";

it.each([true, false, "body", "attachments"] as const)(
  "projects the committed PII redaction setting %s into the session row",
  (piiReplace) => {
    expect(
      projectSessionPatchRowFields(
        { piiReplace },
        {
          ok: true,
          key: "agent:main:main",
          path: "",
          entry: { sessionId: "session-1", piiReplace },
        },
      ),
    ).toContainEqual({ piiReplace });
  },
);
