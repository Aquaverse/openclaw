import { AsyncLocalStorage } from "node:async_hooks";
import { parsePrivacyNotice, type PrivacyNotice } from "../shared/privacy-notice.js";

type Recipient = {
  runId: string;
  sessionKey: string;
  send: (notice: PrivacyNotice) => void;
};

const recipient = new AsyncLocalStorage<Recipient>();

/** Only an interactive, opted-in chat dispatch can receive the private response field. */
export function withPrivacyNoticeRecipient<T>(target: Recipient, run: () => T): T {
  return recipient.run(target, run);
}

export function privacyNoticeHandler(runId: string, sessionKey?: string) {
  const target = recipient.getStore();
  if (!target || target.runId !== runId || target.sessionKey !== sessionKey) {
    return undefined;
  }
  return (value: unknown) => {
    const notice = parsePrivacyNotice(value);
    if (notice) {
      target.send(notice);
    }
  };
}
