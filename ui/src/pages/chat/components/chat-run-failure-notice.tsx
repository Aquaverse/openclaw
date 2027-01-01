import { createMemo, createSignal, lazy, Loading, onSettled, Show } from "solid-js";
import type { ControlUiSurfaceProps } from "../../../../../src/plugin-sdk/control-ui.js";
import type { RunFailureCause } from "../../../../../src/shared/run-failure-notice.js";
import { formatWebUiIconErrorText } from "../../../components/error-presentation.ts";
import { providerDisplayLabel } from "../../../components/provider-icon-data.ts";
import { ReportIssueLink } from "../../../components/report-issue-link.tsx";
import { serviceFailure } from "../../../components/service-failure.ts";
import { CopyButton } from "../../../components/solid/copy-button.tsx";
import { Icon } from "../../../components/solid/icon.tsx";
import { Popover, type PopoverHandle } from "../../../components/solid/popover.tsx";
import { useOptionalApplication } from "../../../lib/reactive/context.ts";
import { getLocale, t } from "../../../lib/reactive/i18n.ts";
import { listen } from "../../../lib/reactive/listener.ts";
import { createScrollStateRef } from "../../../lib/reactive/scroll-state.ts";
import { PluginSurface } from "../../../plugins/control-ui-view.solid.tsx";
import { newSessionSearch } from "../../new-session/location.ts";
import type { FailedMessageEditSource } from "../failed-message-edit.ts";
import { openChatRewindConfirmation } from "./chat-message-confirmation-view.tsx";

// Failure facts and continuation stay eager; only this optional action is deferred.
const ChatFailedMessageEditButton = lazy(() => import("./chat-failed-message-edit-button.tsx"));

let nextPanelId = 0;
// A rejected key or billing problem is fixed under Models, not by another attempt.
const FIX_TITLES = new Map([
  ["auth", "credentialsRejected"],
  ["auth_permanent", "credentialsRejected"],
  ["billing", "billingProblem"],
]);

/** Details open away from the conversation's edges, so they never cover the composer. */
function panelPlacement(line: HTMLElement, panel: HTMLElement): "bottom" | "top" {
  const thread = line.closest(".chat-thread")?.getBoundingClientRect();
  const { top, bottom } = line.getBoundingClientRect();
  const distance = Number.parseFloat(getComputedStyle(panel).marginBlockStart) || 0;
  const below = (thread?.bottom ?? window.innerHeight) - bottom;
  const above = top - (thread?.top ?? 0);
  return below >= panel.offsetHeight + distance || below >= above ? "bottom" : "top";
}

/** One terminal notice, separate from assistant prose and preserved partial output. */
export function ChatRunFailureNotice(props: {
  feedback?: ControlUiSurfaceProps["run-failure-feedback"];
  summary: string;
  cause?: RunFailureCause;
  repeatCount?: number;
  onRetry?: () => void;
  editSource?: FailedMessageEditSource;
  onFocusComposer?: () => void;
}) {
  const panelId = `chat-run-failure-${++nextPanelId}`;
  const [line, setLine] = createSignal<HTMLElement>();
  const [open, setOpen] = createSignal(false);
  const [placement, setPlacement] = createSignal<"bottom" | "top">("bottom");
  let panel: PopoverHandle | undefined;
  const original = createMemo(() => formatWebUiIconErrorText(props.summary).trim());
  const failure = createMemo(() => serviceFailure(props.summary, getLocale(), props.cause));
  const blocked = () => failure().kind === "blocked";
  const limit = () => failure().kind === "attachment-limit";
  const specific = () => blocked() || limit() || failure().kind === "attachment-check";
  const denied = () => failure().kind === "denied";
  const detail = () => failure().detail.trim();
  const fixTitle = () =>
    !specific() && !denied() && props.cause && FIX_TITLES.get(props.cause.failoverReason!);
  const title = () => {
    if (specific()) {
      return detail();
    }
    const zh = getLocale().startsWith("zh");
    if (denied()) {
      return zh ? "模型服务拒绝了本次请求" : "Model service denied this request";
    }
    switch (props.cause?.failoverReason) {
      case "rate_limit":
        return zh ? "模型请求已限速，请稍后重试" : "Model rate limit reached. Try again later.";
      case "timeout":
        return zh ? "模型请求超时，请稍后重试" : "Model request timed out. Try again later.";
      case "server_error":
        return zh ? "模型服务暂时异常，请稍后重试" : "Model service error. Try again later.";
    }
    return t(`chat.recovery.${fixTitle() ?? "failedTitle"}`, {
      provider: providerDisplayLabel(props.cause?.provider ?? ""),
    });
  };
  const app = useOptionalApplication();
  // A continuation reuses the full history and cannot relieve an exhausted context.
  const contextFull = () =>
    props.cause?.failoverReason === "context_overflow" ||
    /^(?:⚠️?\s*)?(?:Context overflow: prompt too large|Auto-compaction could not recover this turn\.|Context window exceeded: estimated input)/iu.test(
      props.summary,
    );
  const openModels = () => (app && fixTitle() ? props.cause?.provider : undefined);
  const concise = createMemo(() => {
    const firstLine = detail().split(/\r?\n/u)[0] ?? "";
    return firstLine.length <= 240 ? firstLine : undefined;
  });
  // The well always holds the full error, so a one-line error is not repeated above it.
  const lead = createMemo(() => (concise() === detail() ? undefined : concise()));
  const logRef = createScrollStateRef(
    (log, state) => {
      log.toggleAttribute("data-fade-top", !state.atStart);
      log.toggleAttribute("data-fade-bottom", !state.atEnd);
    },
    { presented: open, content: detail },
  );
  const place = () => {
    const anchor = line();
    if (anchor && panel) {
      setPlacement(panelPlacement(anchor, panel.overlay.surface));
    }
  };
  let stopFollowing: (() => void) | undefined;
  onSettled(() => () => stopFollowing?.());
  return (
    <openclaw-chat-run-failure-notice style={{ display: "contents" }}>
      <div
        class="chat-run-failure"
        data-privacy-block={
          blocked()
            ? (props.cause?.privacyBlock?.reasons.length ?? 0) > 1
              ? "multiple"
              : "single"
            : undefined
        }
        role="status"
        data-placement={placement()}
        ref={setLine}
      >
        <Popover
          id={panelId}
          class="chat-run-failure__panel"
          label={title()}
          positionAnchor={line()}
          placement={placement()}
          triggerClass="chat-run-failure__toggle"
          triggerAriaLabel={null}
          trigger={
            <>
              <span class="chat-run-failure__icon" aria-hidden="true">
                <Icon name="circleX" />
              </span>
              <span class="chat-run-failure__title">{title()}</span>
              <Show when={(props.repeatCount ?? 1) > 1}>
                <span class="chat-run-failure__repeat">
                  · {t("chat.recovery.failedRepeatCount", { count: String(props.repeatCount) })}
                </span>
              </Show>
              <span class="chat-run-failure__chevron" aria-hidden="true">
                <Icon name="chevronRight" />
              </span>
            </>
          }
          ref={(handle) => {
            panel = handle;
          }}
          onOpenChange={(next) => {
            stopFollowing?.();
            stopFollowing = undefined;
            if (next) {
              place();
              const initialAnchor = line();
              const thread = initialAnchor?.closest(".chat-thread");
              if (initialAnchor && thread) {
                // The accepted overlay lifetime owns following its transcript anchor.
                const follow = () => {
                  const { top, bottom } = initialAnchor.getBoundingClientRect();
                  const bounds = thread.getBoundingClientRect();
                  if (bottom <= bounds.top || top >= bounds.bottom) {
                    panel?.hide();
                  } else {
                    place();
                  }
                };
                const stops = [
                  listen(thread, "scroll", follow, { passive: true }),
                  listen(window, "resize", place),
                ];
                stopFollowing = () => stops.forEach((stop) => stop());
              }
            }
            setOpen(next);
          }}
        >
          <Show when={lead()}>
            <p class="chat-run-failure__summary">
              <bdi>{lead()}</bdi>
            </p>
          </Show>
          {/* Logs are technical strings, so they stay left to right in every locale. */}
          <div class="chat-run-failure__well" dir="ltr">
            <pre
              ref={logRef}
              class="chat-run-failure__log"
              tabindex="0"
              aria-label={t("chat.errorDetails")}
            >
              {detail()}
            </pre>
            <span class="chat-run-failure__copy">
              <CopyButton
                text={detail() === original() ? props.summary : detail()}
                idleLabel={t("chat.copyError")}
                bare
                iconFeedback
              />
            </span>
          </div>
        </Popover>
        <Show when={props.editSource}>
          <Loading fallback={null}>
            <ChatFailedMessageEditButton
              source={props.editSource}
              confirm={openChatRewindConfirmation}
              onFocusComposer={props.onFocusComposer}
            />
          </Loading>
        </Show>
        <Show when={openModels()}>
          {(provider) => (
            <button
              type="button"
              class="btn primary btn--sm chat-run-failure__retry"
              onClick={() =>
                app?.navigate("model-providers", {
                  search: `?provider=${encodeURIComponent(provider())}`,
                })
              }
            >
              {t("chat.recovery.openModels")}
            </button>
          )}
        </Show>
        <Show when={props.onRetry && contextFull() && app}>
          {(context) => (
            <button
              type="button"
              class="btn primary btn--sm"
              onClick={() =>
                context().navigate("new-session", {
                  search: newSessionSearch(context().agentSelection.state.selectedId ?? ""),
                })
              }
            >
              {t("agentChip.newConversation")}
            </button>
          )}
        </Show>
        <Show when={props.onRetry && !contextFull() && !blocked() && !limit()}>
          <button
            type="button"
            class={["btn btn--sm chat-run-failure__retry", { primary: !openModels() }]}
            onClick={() => props.onRetry?.()}
          >
            <Icon name="refresh" />
            {t("chat.recovery.tryAgain")}
          </button>
        </Show>
        <Show when={props.feedback} fallback={<ReportIssueLink />}>
          {(feedback) => (
            <PluginSurface
              surface="run-failure-feedback"
              props={feedback()}
              renderDefault={ReportIssueLink}
            />
          )}
        </Show>
      </div>
    </openclaw-chat-run-failure-notice>
  );
}
