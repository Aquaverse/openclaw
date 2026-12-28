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
  type PiiReplaceSelection,
} from "../../../../../src/shared/askpepio-privacy.ts";
import { fetchControlUiResource } from "../../../app/browser-http.ts";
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
const sources = ["body", "attachment"] as const;
type Source = (typeof sources)[number];

async function readPolicy(agentId: string, signal: AbortSignal) {
  try {
    const response = await fetchControlUiResource(
      `/__askpepio/privacy?agent_id=${encodeURIComponent(agentId)}`,
      {
        cache: "no-store",
        credentials: "same-origin",
        redirect: "error",
        signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
      },
    );
    // Only an authenticated legacy account can opt out of the managed policy UI.
    if (response.status === 204) {
      return "legacy" as const;
    }
    return response.ok ? parseAskPepioPrivacyPolicy(await response.json()) : undefined;
  } catch {
    return undefined;
  }
}

const privacyGroups = {
  identity: ["PERSON", "DATE_OF_BIRTH", "ID", "US_DRIVER_LICENSE"],
  contact: ["PHONE", "EMAIL", "WECHAT_ID", "ADDRESS"],
  finance: ["CARD", "US_BANK_NUMBER", "IBAN_CODE"],
  tax: ["DE_TAX_ID", "DE_SV_NUMBER", "US_SSN"],
  credentials: ["ACCOUNT", "SECRET", "PUBLIC_KEY", "PRIVATE_KEY"],
  network: ["IP", "OTHER_IP"],
  company: ["ORGANIZATION", "TERM"],
};
const groupedCategories = new Set(Object.values(privacyGroups).flat());

type PrivacyRuleRow = { action: string; names: string[] };

function RuleActions(props: { rows: PrivacyRuleRow[]; separator: string }) {
  return (
    <dl>
      <For each={props.rows}>
        {(row) => (
          <>
            <dt data-action={row.action}>{copy(row.action)}</dt>
            <dd>{row.names.join(props.separator)}</dd>
          </>
        )}
      </For>
    </dl>
  );
}

function PrivacyRules(props: { policy: AskPepioPrivacyPolicy }) {
  const separator = () => (getLocale().startsWith("zh") ? "、" : ", ");
  const groups = createMemo(() => {
    const rules: AskPepioPrivacyPolicy["rules"] = {
      ...props.policy.rules,
      ...props.policy.additional_rules,
      ...props.policy.extended_rules,
    };
    const other = Object.keys(rules).filter((key) => !groupedCategories.has(key));
    return Object.entries({ ...privacyGroups, other })
      .map(([group, keys]) => ({
        title: copy(`groups.${group}`),
        combined: group === "finance" || group === "tax",
        rows: ["replace", "mask", "block", "off"]
          .map((action) => ({
            action,
            names: keys
              .filter((key) => rules[key] === action)
              .map((key) => (group === "other" ? key : copy(key))),
          }))
          .filter((row) => row.names.length),
      }))
      .filter((group) => group.rows.length);
  });
  return (
    <details class="chat-privacy__rules">
      <summary>
        <span>{copy("rules")}</span>
        <span class="chat-privacy__muted">{copy("readonly")}</span>
        <Icon name="chevronDown" />
      </summary>
      <For each={groups()}>
        {(group) => (
          <div class="chat-privacy__group" role="group" aria-label={group.title}>
            <h4>{group.title}</h4>
            <Show
              when={group.combined && group.rows.length > 1}
              fallback={<RuleActions rows={group.rows} separator={separator()} />}
            >
              <details class="chat-privacy__mixed">
                <summary>
                  <For each={group.rows}>
                    {(row) => (
                      <span data-action={row.action}>
                        {copy(row.action)} ×{row.names.length}
                      </span>
                    )}
                  </For>
                  <Icon name="chevronDown" />
                </summary>
                <RuleActions rows={group.rows} separator={separator()} />
              </details>
            </Show>
          </div>
        )}
      </For>
    </details>
  );
}

/** Each mounted scope owns its reads. The session owns the optional choice. */
function ManagedPrivacyControl(props: {
  agentId: string;
  connected: boolean;
  preference?: PiiReplaceSelection;
  showReplacements?: boolean;
  onShowReplacements: (checked: boolean) => void;
  disabled: boolean;
  disabledReason?: string;
  onChange: (selection: PiiReplaceSelection) => Promise<void>;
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
  const locked = (source: Source) =>
    policy()?.scope === "all" || (source === "attachment" && policy()?.scope === "attachments");
  const optedIn = (source: Source) => {
    const selection = props.preference;
    if (selection === undefined) {
      // Changing the message switch must not save a forced attachment rule as a personal choice.
      const current = policy();
      return source === "attachment" && current?.scope === "attachments"
        ? current.preferences.attachment_opt_in
        : (current?.effective[source] ?? false);
    }
    return typeof selection === "boolean"
      ? selection
      : selection === (source === "body" ? "body" : "attachments");
  };
  const change = (source: Source, checked: boolean) => {
    if (props.disabled || !policy() || locked(source)) {
      return false;
    }
    const body = source === "body" ? checked : optedIn("body");
    const attachment = source === "attachment" ? checked : optedIn("attachment");
    void props.onChange(body === attachment ? body : body ? "body" : "attachments");
    return true;
  };
  const body = () => locked("body") || optedIn("body");
  const attachment = () => locked("attachment") || optedIn("attachment");
  const hasRequiredRules = () => policy()?.has_block_rules || policy()?.has_mandatory_keywords;
  const status = createMemo(() => {
    const current = policy();
    if (!current) {
      return copy("unavailable");
    }
    if (current.scope === "all") {
      return copy("all");
    }
    if (body()) {
      return copy(attachment() ? "enabled" : "bodyOnly");
    }
    if (attachment()) {
      return copy("attachmentsOnly");
    }
    return copy(hasRequiredRules() ? "requiredOnly" : "disabled");
  });
  const triggerLabel = () => `${t("chat.modelControls.piiReplace")} · ${status()}`;
  const lock = () => (
    <span class="chat-privacy__locked">
      <Icon name="lock" />
      {copy("locked")}
    </span>
  );
  const active = () => Boolean(policy() && (body() || attachment()));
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
          triggerAriaLabel={triggerLabel()}
          triggerTitle={triggerLabel()}
          triggerClass={["chat-controls__privacy", { "is-active": active() }]}
          class="chat-controls__settings-popover chat-privacy"
          trigger={
            <>
              <Icon
                name={policy()?.scope === "all" ? "lock" : active() ? "shieldCheck" : "shield"}
              />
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
                <For each={sources}>
                  {(source) => (
                    <div class="chat-privacy__row">
                      <span>{copy(source)}</span>
                      <Show when={!locked(source)} fallback={lock()}>
                        <Switch
                          size="sm"
                          ariaLabel={copy(source)}
                          checked={optedIn(source)}
                          disabled={props.disabled}
                          onChange={(checked) => change(source, checked)}
                        />
                      </Show>
                    </div>
                  )}
                </For>
                <div class="chat-privacy__muted">
                  {value().scope === "all"
                    ? copy("required")
                    : (props.disabledReason ?? copy("help"))}
                </div>
                <Show when={value().scope !== "all"}>
                  <div class="chat-privacy__muted">{copy("pasted")}</div>
                </Show>
                <div class="chat-privacy__row">
                  <span>{copy("showReplacements")}</span>
                  <Switch
                    size="sm"
                    ariaLabel={copy("showReplacements")}
                    checked={props.showReplacements === true}
                    disabled={props.disabled}
                    onChange={(checked) => props.onShowReplacements(checked)}
                  />
                </div>
                <div class="chat-privacy__muted">{copy("noticeHelp")}</div>
                <Show when={hasRequiredRules()}>
                  <div class="chat-privacy__note">
                    <strong>{copy("always")}</strong>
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
    | "piiShowReplacements"
    | "onPiiShowReplacementsSelect"
  > & { model?: string; disabled: boolean; supported: boolean },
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
  const setShowReplacements = (checked: boolean) => {
    void props.onPiiShowReplacementsSelect?.(checked, props.sessionKey);
  };
  const basicToggle = () => (
    <>
      <openclaw-tooltip
        prop:content={props.piiReplaceMutationDisabledReason ?? piiReplaceTooltip()}
      >
        <button
          type="button"
          class={["chat-controls__pii-toggle", { "is-active": piiReplaceSelection.read() }]}
          aria-label={piiReplaceTooltip()}
          aria-pressed={piiReplaceSelection.read() ? "true" : "false"}
          disabled={props.disabled}
          data-pii-replace={piiReplaceSelection.read() ? "true" : "false"}
          onClick={() => {
            void piiReplaceSelection.select(!piiReplaceSelection.read());
          }}
        >
          <Icon name={piiReplaceSelection.read() ? "shieldCheck" : "shield"} />
        </button>
      </openclaw-tooltip>
      <openclaw-tooltip
        prop:content={props.piiReplaceMutationDisabledReason ?? copy("showReplacements")}
      >
        <button
          type="button"
          class={["chat-controls__pii-toggle", { "is-active": props.piiShowReplacements === true }]}
          aria-label={copy("showReplacements")}
          aria-pressed={props.piiShowReplacements === true ? "true" : "false"}
          disabled={props.disabled}
          onClick={() => setShowReplacements(!props.piiShowReplacements)}
        >
          <Icon name={props.piiShowReplacements ? "eye" : "eyeOff"} />
        </button>
      </openclaw-tooltip>
    </>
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
          showReplacements={props.piiShowReplacements}
          onShowReplacements={setShowReplacements}
          onChange={piiReplaceSelection.select}
          legacy={() => (props.supported ? basicToggle() : null)}
        />
      )}
    </Show>
  );
}
