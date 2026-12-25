import type {
  PrivacyBlock,
  PrivacyReason,
} from "../../../../packages/gateway-protocol/src/privacy-block.ts";
import { t } from "../../i18n/index.ts";
import { registerModelControlsEnglish } from "../../i18n/locales/en-model-controls.ts";

const keys = { body: "blockedBody", attachment: "blockedAttachment", request: "blockedRequest" };

export function privacyBlockText(block: PrivacyBlock): string {
  registerModelControlsEnglish();
  const bySource = new Map<PrivacyReason["source"], string[]>();
  for (const { source, category } of block.reasons) {
    const labels = bySource.get(source) ?? [];
    labels.push(t(`chat.modelControls.privacy.${category}`));
    bySource.set(source, labels);
  }
  const groups = Array.from(bySource, ([source, labels]) =>
    t(`chat.modelControls.privacy.${keys[source]}`, {
      categories: labels.join(t("chat.modelControls.privacy.ruleSeparator")),
    }),
  );
  return t("chat.modelControls.privacy.blockedWithReasons", { reasons: groups.join("") });
}
