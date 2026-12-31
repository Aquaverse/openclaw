import { createMemo, Loading, Show } from "solid-js";
import type { CronRunLogEntry } from "../../api/types.ts";
import { t } from "../../lib/reactive/i18n.ts";
import type { CronProps } from "./view-types.ts";

export function RunSession(props: {
  entry: CronRunLogEntry;
  resolve: CronProps["resolveRunSession"];
}) {
  const open = createMemo(() => props.resolve?.(props.entry));
  return (
    <Loading fallback={<span class="muted">{t("common.loading")}</span>}>
      <Show
        when={open()}
        fallback={<div class="muted">{t("cron.runEntry.sessionUnavailable")}</div>}
      >
        <button type="button" class="btn btn--sm cron-run-session" onClick={() => open()?.()}>
          {t("cron.runEntry.openSession")}
        </button>
      </Show>
    </Loading>
  );
}
