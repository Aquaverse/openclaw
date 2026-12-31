/* @vitest-environment jsdom */
import { expect, it, onTestFinished } from "vitest";
import { createNestedToolActivity } from "../../../../../src/sessions/nested-tool-activity.ts";
import { prepareChatHistoryFixture } from "../../../test-helpers/chat-activity-fixtures.ts";
import { attachHistoryActivity } from "../chat-history-snapshot.ts";
import { buildChatItems } from "../chat-thread-build.ts";
import { createProps } from "../chat-thread.test-support.ts";
import { createActivityGroupHarness } from "./chat-message-native.test-support.tsx";
import {
  createAssistantMessage,
  createToolCall,
  createToolResultMessage,
} from "./chat-message.test-support.ts";
import { settleToolBridges } from "./chat-tool-render.test-support.ts";

it.each([
  ["google_docs_read", 1, undefined],
  ["google_sheets_read", 1, undefined],
  ["google_drive_list", 1, undefined],
  ["gmail_list_labels", 1, undefined],
  ["google_docs_read", 2, undefined],
  ["google_docs_read", 1, "independent dispatch failure"],
] as const)(
  "keeps one operation per %s dispatch across %i attempts",
  async (name, count, separateError) => {
    const summaryContainer = document.body.appendChild(document.createElement("div"));
    onTestFinished(() => summaryContainer.remove());
    const activityRoot = createActivityGroupHarness(summaryContainer);
    const runId = "connector-run";
    const args = { id: "demo" };
    const isError = name !== "gmail_list_labels";
    const text = isError ? "google-workspace.oauth.refresh failed (400)" : "labels";
    const result = { content: [{ type: "text", text }] };
    const messages = Array.from({ length: count }, (_, index) => {
      const id = "dispatch-" + index;
      const envelope =
        name === "google_docs_read"
          ? { status: "error", tool: "dispatch_action", error: separateError ?? text }
          : { tool: { id: name }, result };
      return [
        createAssistantMessage([createToolCall(id, "dispatch_action", { id: name, args })], {
          runId,
          timestamp: 2000,
        }),
        {
          ...createNestedToolActivity({
            runId,
            scopeId: "scope",
            afterEntryId: id,
            startOrder: index,
            parentToolCallId: id,
            toolCallId: "nested-" + index,
            toolName: name,
            input: args,
            result,
            isError,
            startedAt: 2100,
            timestamp: 2200,
          }),
          runId,
          __openclaw: { runId },
        },
        createToolResultMessage(
          id,
          "dispatch_action",
          [{ type: "text", text: JSON.stringify(envelope) }],
          { runId, isError, timestamp: 3000 },
        ),
      ];
    }).flat();
    for (const expanded of [false, true]) {
      const history = attachHistoryActivity(prepareChatHistoryFixture(messages));
      const groups = buildChatItems(createProps({ messages: history.messages })).filter(
        (item) => item.kind === "group",
      );
      activityRoot.render(groups, {
        showToolCalls: true,
        showReasoning: true,
        isToolMessageExpanded: () => true,
        isToolExpanded: () => expanded,
      });
      await settleToolBridges(summaryContainer);
      expect(summaryContainer.querySelectorAll(".chat-tool-row")).toHaveLength(
        separateError ? 2 : count,
      );
      if (expanded) {
        expect(summaryContainer.textContent).toContain(text);
        if (separateError) {
          expect(summaryContainer.textContent).toContain(separateError);
        }
      }
    }
  },
);
