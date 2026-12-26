import { uniqueStrings } from "@openclaw/normalization-core/string-normalization";
import { createMemo, For, Loading } from "solid-js";
import type { ControlUiSessionPreview } from "../../../../src/gateway/control-ui-contract.js";
import { highlightCodeHtml } from "../../components/markdown-code-blocks.ts";
import { providerIdFromModelRef } from "../../components/provider-icon-data.ts";
import { Icon } from "../../components/solid/icon.tsx";
import { ModelPicker } from "../../components/solid/model-picker.tsx";
import { SanitizedHtml } from "../../components/solid/sanitized-html.tsx";
import { registerModelControlsEnglish } from "../../i18n/locales/en-model-controls.ts";
import { registerPreferencesEnglish } from "../../i18n/locales/en-preferences.ts";
import { canCallGatewayMethod } from "../../lib/gateway-methods.ts";
import { registerEnglishCatalog, t } from "../../lib/reactive/i18n.ts";
import { productShellPolicy } from "../../product-shell-policy.ts";
import { CronScratchEditor } from "./scratch-editor.tsx";
import { Advanced } from "./view-delivery.tsx";
import {
  collectBlockingFields,
  focusFormField,
  errorIdForField,
  inputIdForField,
  CronSelect,
} from "./view-fields.tsx";
import {
  ScheduleControls,
  ScheduleDetails,
  ScheduleSummary,
  TRAY_SCHEDULE_FIELDS,
  TrayErrors,
} from "./view-schedule.tsx";
import type { CronProps, CronPanelMode } from "./view-types.ts";

registerEnglishCatalog(registerPreferencesEnglish);
registerEnglishCatalog(registerModelControlsEnglish);

type EditorProps = CronProps & {
  mode: CronPanelMode;
};

function payloadFacts(props: CronProps) {
  const payloadLocked = () => props.form.payloadLocked;
  const isAgentTurn = () => !payloadLocked() && props.form.payloadKind === "agentTurn";
  const supportsAnnounce = () =>
    props.form.payloadKind === "agentTurn" ||
    (props.form.sessionTarget !== "main" && payloadLocked());
  const selectedDeliveryMode = () =>
    props.form.deliveryMode === "announce" && !supportsAnnounce()
      ? "none"
      : props.form.deliveryMode;
  return { payloadLocked, isAgentTurn, supportsAnnounce, selectedDeliveryMode };
}

/** Why the save button is disabled, and which fields block it. */
function createSubmitState(props: CronProps) {
  const { selectedDeliveryMode } = payloadFacts(props);
  const blockingFields = createMemo(() =>
    collectBlockingFields(props.fieldErrors, props.form, selectedDeliveryMode()),
  );
  const blockedByValidation = () => props.canManage && !props.busy && blockingFields().length > 0;
  const submitDisabledReason = () =>
    blockedByValidation() && !props.canSubmit
      ? blockingFields().length === 1
        ? t("cron.form.fixFields", { count: String(blockingFields().length) })
        : t("cron.form.fixFieldsPlural", { count: String(blockingFields().length) })
      : "";
  return { blockingFields, blockedByValidation, submitDisabledReason };
}

/** Save or create, with Cancel. Edit puts these in the header; create ends the form with them. */
export function EditorActions(props: EditorProps & { onCancel: () => void }) {
  const { submitDisabledReason } = createSubmitState(props);
  return (
    <div class={["cron-editor-actions", `cron-editor-actions--${props.mode}`]}>
      {submitDisabledReason() ? (
        <div class="cron-submit-reason" aria-live="polite">
          {submitDisabledReason()}
        </div>
      ) : undefined}
      <button
        type="button"
        class="btn btn--ghost"
        data-test-id="cron-cancel"
        disabled={props.busy}
        onClick={() => props.onCancel()}
      >
        {t("cron.form.cancel")}
      </button>
      {props.canManage ? (
        <>
          {props.mode === "create" && props.form.scheduleKind !== "event" ? (
            <button
              type="button"
              class="btn"
              data-test-id="cron-submit-run"
              disabled={props.busy || !props.canSubmit}
              onClick={() => props.onSubmitRunNow()}
            >
              {props.form.scheduleKind === "at"
                ? t("cron.form.runOnceNow")
                : t("cron.form.createAndRun")}
            </button>
          ) : undefined}
          <button
            type="button"
            class="btn primary"
            data-test-id="cron-submit"
            disabled={props.busy || !props.canSubmit}
            onClick={() => props.onSubmit()}
          >
            {props.busy
              ? t("cron.form.saving")
              : props.mode === "job"
                ? t("cron.form.saveChanges")
                : t("cron.form.createTask")}
          </button>
        </>
      ) : undefined}
    </div>
  );
}

export function Editor(props: EditorProps & { dialog?: boolean }) {
  const { payloadLocked, isAgentTurn, supportsAnnounce, selectedDeliveryMode } =
    payloadFacts(props);
  const { blockingFields, blockedByValidation } = createSubmitState(props);
  const agentOptions = createMemo(() => {
    const choices = uniqueStrings(
      [...props.agentSuggestions, props.form.agentId].filter(Boolean),
    ).map((value) => ({ value, label: value }));
    if (!productShellPolicy.visibleAgentIds) {
      choices.unshift({ value: "", label: t("agents.default") });
    }
    return choices;
  });
  const target = createMemo(() => props.targetSession, {
    equals: (a, b) => a?.scope === b?.scope && a?.key === b?.key && a?.title === b?.title,
  });
  const sessionTitle = createMemo(() => {
    const session = target();
    const snapshot = props.gateway?.snapshot;
    if (
      !session ||
      session.title ||
      !snapshot?.client ||
      !canCallGatewayMethod(snapshot, "controlUi.sessionPreview", "operator.read")
    ) {
      return session?.title;
    }
    return snapshot.client
      .request<ControlUiSessionPreview>("controlUi.sessionPreview", { sessionKey: session.key })
      .then((result) =>
        result.status === "ok" ? result.title?.trim() || result.derivedTitle?.trim() : undefined,
      )
      .catch(() => undefined);
  });
  const sessionPicker = (title?: string) => {
    const value = props.form.sessionTarget;
    return (
      <CronSelect
        {...props}
        field="sessionTarget"
        label={t("cron.form.runsIn")}
        help={t("cron.form.sessionHelp")}
        quietHelp
        options={[
          { value: "main", label: t("cron.form.mainSession") },
          { value: "isolated", label: t("cron.form.isolatedSession") },
          ...(value === "main" || value === "isolated"
            ? []
            : [
                {
                  value,
                  label:
                    value === "current"
                      ? t("chat.modelControls.selectionScopeSessionLabel")
                      : title || t("tabs.sessions"),
                },
              ]),
        ]}
      />
    );
  };
  return (
    <>
      <fieldset
        class="cron-editor"
        disabled={props.busy || !props.canManage}
        aria-busy={props.busy ? "true" : "false"}
      >
        <PromptBlock {...props} payloadLocked={payloadLocked()} isAgentTurn={isAgentTurn()} />
        <ScheduleDetails {...props} />
        <div class="settings-group cron-editor-card">
          <CronSelect
            {...props}
            field="agentId"
            label={t("cron.form.agentId")}
            value={
              props.form.agentId || (productShellPolicy.visibleAgentIds?.has("main") ? "main" : "")
            }
            options={agentOptions()}
            disabled={props.form.clearAgent}
          />
          <Loading on={target()} fallback={sessionPicker()}>
            {sessionPicker(sessionTitle())}
          </Loading>
        </div>
        {!productShellPolicy.userAutomationsOnly ? (
          <Advanced
            {...props}
            mode={props.mode}
            isAgentTurn={isAgentTurn()}
            supportsAnnounce={supportsAnnounce()}
            selectedDeliveryMode={selectedDeliveryMode()}
          />
        ) : null}
        {blockedByValidation() ? (
          <div class="cron-form-status" role="status" aria-live="polite">
            <div class="cron-form-status__title">{t("cron.form.cantAddYet")}</div>
            <div class="cron-help">{t("cron.form.fillRequired")}</div>
            <ul class="cron-form-status__list">
              <For each={blockingFields()} keyed={(field) => field.inputId}>
                {(field) => (
                  <li>
                    <button
                      type="button"
                      class="cron-form-status__link"
                      onClick={() => focusFormField(field().inputId)}
                    >
                      {field().label}: {t(field().message)}
                    </button>
                  </li>
                )}
              </For>
            </ul>
          </div>
        ) : undefined}
      </fieldset>
      {props.editingJob && props.canManage ? (
        <CronScratchEditor
          jobId={props.editingJob.id}
          gateway={props.gateway}
          getRetired={props.getActionRetired}
        />
      ) : undefined}
      {!props.dialog && props.mode === "create" && props.canManage ? (
        <EditorActions {...props} onCancel={() => props.onClosePanel()} />
      ) : undefined}
    </>
  );
}

/**
 * The automation as one composer: name and prompt on the sheet, and when and how it runs on
 * the tray tucked under it.
 */
function PromptBlock(
  props: CronProps & {
    payloadLocked: boolean;
    isAgentTurn: boolean;
  },
) {
  const lockedPayloadLabel = () =>
    props.form.payloadKind === "script" ? t("cron.form.script") : t("cron.form.command");
  const promptLabel = () =>
    props.payloadLocked
      ? lockedPayloadLabel()
      : props.form.payloadKind === "systemEvent"
        ? t("cron.form.mainTimelineMessage")
        : t("cron.form.assistantTaskPrompt");
  const promptHelp = () =>
    props.payloadLocked
      ? t("cron.form.readOnlyPayloadHelp")
      : props.form.payloadKind === "systemEvent"
        ? t("cron.form.systemEventHelp")
        : t("cron.form.agentTurnHelp");
  const modelError = () => props.fieldErrors.payloadModel;
  const thinkingOptions = createMemo(() => [
    { value: "", label: t("agents.default") },
    { value: "off", label: t("quickSettings.model.thinkingLevels.off") },
    { value: "minimal", label: t("quickSettings.model.thinkingLevels.minimal") },
    { value: "low", label: t("quickSettings.model.thinkingLevels.low") },
    { value: "medium", label: t("quickSettings.model.thinkingLevels.medium") },
    { value: "high", label: t("quickSettings.model.thinkingLevels.high") },
    { value: "xhigh", label: t("quickSettings.model.thinkingLevels.xhigh") },
    { value: "max", label: t("quickSettings.model.thinkingLevels.max") },
    ...(props.form.payloadThinking &&
    !["off", "minimal", "low", "medium", "high", "xhigh", "max"].includes(
      props.form.payloadThinking,
    )
      ? [{ value: props.form.payloadThinking, label: props.form.payloadThinking }]
      : []),
  ]);
  const modelOptions = createMemo(() =>
    uniqueStrings(props.modelSuggestions).map((value) => {
      const provider = providerIdFromModelRef(value);
      return { value, label: value, provider: provider ?? undefined };
    }),
  );
  const nameError = () => props.fieldErrors.name;
  const payloadError = () => props.fieldErrors.payloadText;
  return (
    <div class="cron-prompt cron-prompt--editing">
      <div class="cron-prompt__sheet">
        <textarea
          id={inputIdForField("name")}
          class="cron-prompt__name"
          rows="1"
          value={props.form.name}
          aria-label={t("cron.form.fieldName")}
          aria-required="true"
          aria-invalid={nameError() ? "true" : "false"}
          aria-describedby={nameError() ? errorIdForField("name") : undefined}
          placeholder={t("cron.form.namePlaceholder")}
          onKeyDown={(event) => {
            // The name is one line that wraps, as the single-line field it replaces.
            if (event.key === "Enter" && !event.isComposing) {
              event.preventDefault();
            }
          }}
          onInput={(event) =>
            props.onFormChange({ name: event.currentTarget.value.replace(/[\r\n]+/g, "") })
          }
        />
        {nameError() ? (
          <div id={errorIdForField("name")} class="cron-help cron-error" role="alert">
            {t(nameError() ?? "")}
          </div>
        ) : undefined}
        {props.payloadLocked ? (
          <>
            <pre
              id="cron-payload-text"
              class="code-block cron-payload-code"
              data-test-id="cron-payload-code"
              tabindex="0"
              role="region"
              aria-label={promptLabel()}
            >
              <SanitizedHtml
                tag="code"
                class="hljs"
                html={highlightCodeHtml(
                  props.form.payloadText,
                  props.form.payloadKind === "script" ? "javascript" : "bash",
                )}
              />
            </pre>
            <div class="cron-help cron-prompt__note">{promptHelp()}</div>
          </>
        ) : (
          <>
            <textarea
              id="cron-payload-text"
              class="cron-prompt__text"
              rows="3"
              value={props.form.payloadText}
              aria-label={promptLabel()}
              aria-required="true"
              placeholder={t("cron.form.promptPlaceholder")}
              aria-invalid={payloadError() ? "true" : "false"}
              aria-describedby={[
                "cron-payload-text-help",
                payloadError() ? errorIdForField("payloadText") : "",
              ]
                .filter(Boolean)
                .join(" ")}
              onInput={(e) =>
                props.onFormChange({
                  payloadText: e.currentTarget.value,
                })
              }
            />
            <span id="cron-payload-text-help" class="sr-only">
              {promptHelp()}
            </span>
          </>
        )}
        {payloadError() ? (
          <div id={errorIdForField("payloadText")} class="cron-help cron-error" role="alert">
            {t(payloadError() ?? "")}
          </div>
        ) : undefined}
      </div>
      <div class="cron-prompt__tray">
        <div class="cron-prompt__controls">
          <span class="cron-prompt__clock" aria-hidden="true">
            <Icon name="clock" />
          </span>
          <ScheduleControls {...props} />
        </div>
        {props.isAgentTurn ? (
          <span class="cron-prompt__run-controls">
            <span class="cron-run-field" title={t("cron.form.modelHelp")}>
              <span>{t("cron.form.model")}</span>
              <ModelPicker
                id="cron-payload-model-picker"
                label={t("cron.form.model")}
                value={props.form.payloadModel}
                options={[
                  { value: "", label: t("quickSettings.model.default") },
                  ...modelOptions(),
                ]}
                custom={{
                  id: inputIdForField("payloadModel"),
                  label: t("cron.form.customModel"),
                  placeholder: t("cron.form.modelPlaceholder"),
                  invalid: Boolean(modelError()),
                  describedBy: modelError() ? errorIdForField("payloadModel") : undefined,
                }}
                onChange={(payloadModel) => props.onFormChange({ payloadModel })}
              />
            </span>
            <span class="cron-run-field" title={t("quickSettings.model.thinking")}>
              <span>{t("quickSettings.model.thinking")}</span>
              <CronSelect
                {...props}
                field="payloadThinking"
                label={t("quickSettings.model.thinking")}
                errorKey="payloadThinking"
                inline
                options={thinkingOptions()}
              />
            </span>
          </span>
        ) : undefined}
        <TrayErrors
          fieldErrors={props.fieldErrors}
          fields={[...TRAY_SCHEDULE_FIELDS, "payloadModel", "payloadThinking"]}
        />
        <ScheduleSummary {...props} />
      </div>
    </div>
  );
}
