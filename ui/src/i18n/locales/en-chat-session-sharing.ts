import type { TranslationMap } from "../lib/types.ts";
import { registerChatSessionEnglish } from "./en-chat-session.ts";
import { en } from "./en.ts";

const catalog = {
  chat: {
    sessionSharing: {
      noPeopleFound: "No people match your search.",
      tryAnotherName: "Try another name",
      visibility: "Visibility",
      publishDraft: "Publish draft",
      noPeople: "No paired people yet.",
      publicAccess: "Public access",
      publishSnapshot: "Share a read-only snapshot?",
      updateSnapshot: "Update snapshot",
      snapshotNotice:
        "Check the text for private information. Anyone with a personal link can read it. Workspace links require sign-in and active membership in the same workspace. Updating a snapshot invalidates the old link. Attachments and later messages stay private. Revoking a link cannot recall saved copies.",
      localOnly: "Turn off the previous local link before creating a public snapshot.",
      snapshotPolicyUnavailable:
        "Sharing is blocked because the privacy policy could not be verified. Reopen sharing and try again.",
      snapshotRestricted: "Your workspace policy blocks this content from being shared.",
      snapshotRunning:
        "The assistant is still replying. Sharing has not started. Wait for the reply to finish, then try again.",
      createAndCopy: "Create and copy link",
      updateAndCopy: "Update and copy link",
      snapshotCopyFailed: "Link created. Copy it manually from the sharing menu.",
      snapshotChanged: "The conversation changed. Review the latest preview before sharing.",
      emptySnapshot: "There is no conversation text to share.",
      largeSnapshot: "This conversation exceeds the 20 MB sharing limit.",
      notPublic: "Only signed-in people with access can view this session.",
      enablePublicAccess: "Enable public access…",
      disablePublicAccess: "Disable public access",
      copyPublicLink: "Copy public link",
      publicConfirmTitle: "Make this session public?",
      publicConfirmMessage:
        "Anyone with the public link can read existing and future conversation text, including all messages, agent replies, and progress, plus tool names, short argument summaries, and images without signing in.\n\nReasoning, tool-result text, and private dashboards stay hidden. Image contents are not redacted. Review for private information before sharing; disabling access cannot recall downloaded copies.",
      publicConfirmEnable: "Make public",
      publicEnabled: "Public access enabled. Copy the public link from session sharing.",
      publicDisabled: "Public access disabled.",
    },
  },
} satisfies TranslationMap;

export const registerChatSessionSharingEnglish = Object.assign(
  () => {
    registerChatSessionEnglish();
    Object.assign(en.chat.sessionSharing, catalog.chat.sessionSharing);
  },
  { catalog },
);
