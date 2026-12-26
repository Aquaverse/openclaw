// Destination descriptions stay runtime-free for schema and CLI imports.
// Runtime target mapping belongs to the action-spec owner.
/** Human-readable description for a single message-action destination. */
export const CHANNEL_TARGET_DESCRIPTION =
  "Recipient/channel: E.164 for WhatsApp/Signal, Telegram chat id/@username, Discord/Slack/Mattermost <channelId|user:ID|channel:ID>, or iMessage handle/chat_id";

/** Human-readable description for repeated message-action destinations. */
export const CHANNEL_TARGETS_DESCRIPTION =
  "Recipient/channel targets (same format as --target); accepts ids or names when the directory is available.";

export const CHANNEL_HISTORY_DESCRIPTION =
  " For read, Slack accepts a channel ID or #name. Telegram history is limited to the current authenticated group and topic, not desktop or other chats. WhatsApp history is unavailable.";
