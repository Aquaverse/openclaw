import { For, Show } from "solid-js";
import type { PrivacyNotice } from "../../../../../src/shared/privacy-notice.ts";
import { t } from "../../../lib/reactive/i18n.ts";

export function ChatPrivacyLog(props: { notice: PrivacyNotice }) {
  return (
    <details class="chat-privacy-log">
      <summary>{t("chat.modelControls.privacy.notice")}</summary>
      <For each={props.notice.replacements}>
        {(item) => (
          <div>
            <strong>
              {item.source === "attachment"
                ? t("chat.modelControls.privacy.noticeAttachment")
                : t("chat.modelControls.privacy.noticeBody")}
            </strong>{" "}
            <span>
              <bdi>{item.original}</bdi> → <bdi>{item.surrogate}</bdi>
            </span>
          </div>
        )}
      </For>
      <Show when={props.notice.omitted}>… +{props.notice.omitted}</Show>
    </details>
  );
}
