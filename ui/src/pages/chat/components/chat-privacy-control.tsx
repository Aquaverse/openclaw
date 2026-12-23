import {
  createMemo,
  createUniqueId,
  type Element,
  For,
  Loading,
  onSettled,
  refresh,
  Show,
} from "solid-js";
import {
  parseAskPepioPrivacyPolicy,
  type AskPepioPrivacyPolicy,
} from "../../../../../src/shared/askpepio-privacy.ts";
import { Icon } from "../../../components/solid/icon.tsx";
import { Popover, type PopoverHandle } from "../../../components/solid/popover.tsx";
import { Switch } from "../../../components/solid/switch.tsx";
import { getLocale, t } from "../../../lib/reactive/i18n.ts";
import { listen } from "../../../lib/reactive/listener.ts";
import { createDocumentVisibility } from "../../../lib/reactive/platform.ts";
import { createInterval } from "../../../lib/reactive/timers.ts";
import type { ChatModelControlsProps } from "./chat-model-controls.types.ts";
import { createPiiReplaceSelection } from "./chat-pii-replace-selection.ts";

const copy = (key: string) => t(`chat.modelControls.privacy.${key}`);

async function readPolicy(agentId: string, signal: AbortSignal) {
  try {
    const response = await fetch(`/__askpepio/privacy?agent_id=${encodeURIComponent(agentId)}`, {
      cache: "no-store",
      credentials: "same-origin",
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
    });
    // Only an authenticated legacy account can opt out of the managed policy UI.
    if (response.status === 204) {
      return "legacy" as const;
    }
    return response.ok ? parseAskPepioPrivacyPolicy(await response.json()) : undefined;
  } catch {
    return undefined;
  }
}

function PrivacyRules(props: { policy: AskPepioPrivacyPolicy }) {
  const groups = createMemo(() => {
    const items = Object.entries(props.policy.rules);
    const separator = getLocale().startsWith("zh") ? "、" : ", ";
    return ["replace", "mask", "block", "off"]
      .map((action) => ({
        action: copy(action),
        names: items
          .filter(([, value]) => value === action)
          .map(([key]) => copy(key))
          .join(separator),
      }))
      .filter((row) => row.names);
  });
  return (
    <details class="chat-privacy__rules">
      <summary>
        <span>{copy("rules")}</span>
        <span class="chat-privacy__muted">{copy("readonly")}</span>
        <Icon name="chevronDown" />
      </summary>
      <dl>
        <For each={groups()}>
          {(row) => (
            <>
              <dt>{row.action}</dt>
              <dd>{row.names}</dd>
            </>
          )}
        </For>
      </dl>
    </details>
  );
}

/** Each mounted scope owns its reads. The session owns the optional choice. */
function ManagedPrivacyControl(props: {
  agentId: string;
  connected: boolean;
  preference?: boolean;
  disabled: boolean;
  disabledReason?: string;
  onChange: (checked: boolean) => Promise<void>;
  legacy: () => Element;
}) {
  const id = createUniqueId();
  const lifetime = new AbortController();
  const visible = createDocumentVisibility();
  const result = createMemo(() =>
    props.connected ? readPolicy(props.agentId, lifetime.signal) : undefined,
  );
  const policy = createMemo(() => {
    const current = result();
    return current === "legacy" ? undefined : current;
  });
  const reload = () => {
    if (props.connected && !lifetime.signal.aborted) {
      void refresh(result);
    }
  };
  createInterval(reload, () => (visible() && props.connected ? 60000 : undefined));
  onSettled(() => {
    const stop = listen(window, "focus", reload);
    const deactivate = listen(window, "askpepio:gateway-activate", reload);
    return () => {
      lifetime.abort();
      stop();
      deactivate();
    };
  });
  let panel: PopoverHandle | undefined;
  const body = () =>
    policy()?.scope === "all" || (props.preference ?? policy()?.effective.body ?? false);
  const status = () => {
    switch (policy()?.scope) {
      case "all":
        return copy("all");
      case "attachments":
        return copy(body() ? "bodyOn" : "bodyOff");
      case "user":
        return copy(body() ? "enabled" : "disabled");
      default:
        return copy("unavailable");
    }
  };
  const lock = () => (
    <span class="chat-privacy__locked">
      <Icon name="lock" />
      {copy("locked")}
    </span>
  );
  const label = () => copy(policy()?.scope === "user" ? "both" : "body");
  const active = () => Boolean(policy() && (policy()?.scope !== "user" || body()));
  return (
    <Loading
      fallback={
        <button type="button" disabled class="chat-controls__privacy">
          <Icon name="shield" />
          <span>{copy("pending")}</span>
        </button>
      }
    >
      <Show when={result() !== "legacy"} fallback={props.legacy()}>
        <Popover
          id={id}
          ref={(handle) => (panel = handle)}
          sameRoot
          lazy
          placement="top-end"
          label={t("chat.modelControls.piiReplace")}
          triggerAriaLabel={`${t("chat.modelControls.piiReplace")} · ${status()}`}
          triggerClass={["chat-controls__privacy", { "is-active": active() }]}
          class="chat-controls__settings-popover chat-privacy"
          trigger={
            <>
              <Icon name={active() ? "shieldCheck" : "shield"} />
              <span>{status()}</span>
              <Icon name="chevronDown" />
            </>
          }
          onOpenChange={(open) => {
            if (open) {
              reload();
            }
          }}
        >
          <div class="chat-privacy__heading">
            <strong>{t("chat.modelControls.piiReplace")}</strong>
            <Show when={policy()}>
              {(value) => (
                <span class="chat-privacy__muted">
                  {t("chat.modelControls.privacy.version", {
                    version: String(value().policy_version),
                  })}
                </span>
              )}
            </Show>
            <button type="button" aria-label={t("common.close")} onClick={() => panel?.hide()}>
              <Icon name="x" />
            </button>
          </div>
          <Show
            when={policy()}
            fallback={
              <div class="chat-privacy__row" role="status">
                {copy("error")}
                <button class="btn" type="button" disabled={!props.connected} onClick={reload}>
                  {t("common.retry")}
                </button>
              </div>
            }
          >
            {(value) => (
              <>
                <div class="chat-privacy__row">
                  <span>{label()}</span>
                  <Show when={value().scope !== "all"} fallback={lock()}>
                    <Switch
                      size="sm"
                      ariaLabel={label()}
                      checked={body()}
                      disabled={props.disabled}
                      onChange={(checked) => {
                        if (props.disabled || !policy() || policy()?.scope === "all") {
                          return false;
                        }
                        void props.onChange(checked);
                        return true;
                      }}
                    />
                  </Show>
                </div>
                <Show when={value().scope !== "user"}>
                  <div class="chat-privacy__row">
                    <span>{copy("attachment")}</span>
                    {lock()}
                  </div>
                </Show>
                <div class="chat-privacy__muted">
                  {value().scope === "all"
                    ? copy("required")
                    : (props.disabledReason ?? copy("help"))}
                </div>
                <Show
                  when={
                    value().scope === "attachments" ||
                    value().has_block_rules ||
                    value().has_mandatory_keywords
                  }
                >
                  <div class="chat-privacy__note">
                    {value().scope === "attachments" && <div>{copy("pasted")}</div>}
                    {value().has_block_rules && <div>{copy("blocks")}</div>}
                    {value().has_mandatory_keywords && <div>{copy("mandatory")}</div>}
                  </div>
                </Show>
                <PrivacyRules policy={value()} />
              </>
            )}
          </Show>
        </Popover>
      </Show>
    </Loading>
  );
}

export function ChatPrivacyControl(
  props: Pick<
    ChatModelControlsProps,
    | "connected"
    | "privacyAgentId"
    | "privacyConnection"
    | "sessionKey"
    | "piiReplace"
    | "piiReplaceMutationDisabledReason"
    | "onPiiReplaceSelect"
  > & { model?: string; disabled: boolean },
) {
  const piiReplaceSelection = createPiiReplaceSelection(props);
  const piiReplaceTooltip = () =>
    piiReplaceSelection.read()
      ? t("chat.modelControls.piiReplaceEnabled")
      : t("chat.modelControls.piiReplaceDisabled");
  const privacyScope = createMemo(
    () => {
      if (document.documentElement.dataset.askpepioAccount !== "true") {
        return undefined;
      }
      return {
        agentId: props.privacyAgentId ?? "main",
        connection: props.privacyConnection,
        session: props.sessionKey,
        connected: props.connected,
        model: props.model,
      };
    },
    {
      equals: (a, b) =>
        a?.agentId === b?.agentId &&
        a?.connection === b?.connection &&
        a?.session === b?.session &&
        a?.connected === b?.connected &&
        a?.model === b?.model,
    },
  );
  const basicToggle = () => (
    <openclaw-tooltip prop:content={props.piiReplaceMutationDisabledReason ?? piiReplaceTooltip()}>
      <button
        type="button"
        class={["chat-controls__pii-toggle", { "is-active": piiReplaceSelection.read() }]}
        aria-label={piiReplaceTooltip()}
        aria-pressed={piiReplaceSelection.read() ? "true" : "false"}
        disabled={props.disabled}
        data-pii-replace={piiReplaceSelection.read() ? "true" : "false"}
        onClick={() => piiReplaceSelection.select(!piiReplaceSelection.read())}
      >
        <Icon name={piiReplaceSelection.read() ? "shieldCheck" : "shield"} />
      </button>
    </openclaw-tooltip>
  );
  return (
    <Show keyed when={privacyScope()} fallback={basicToggle()}>
      {(scope) => (
        <ManagedPrivacyControl
          agentId={scope.agentId}
          connected={scope.connected}
          preference={piiReplaceSelection.preference()}
          disabled={props.disabled}
          disabledReason={props.piiReplaceMutationDisabledReason}
          onChange={piiReplaceSelection.select}
          legacy={basicToggle}
        />
      )}
    </Show>
  );
}
