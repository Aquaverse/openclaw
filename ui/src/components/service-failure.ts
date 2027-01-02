import {
  STARTUP_INTERRUPTED_ERROR,
  CRON_SETUP_TIMEOUT_ERROR,
  CRON_PRE_EXECUTION_TIMEOUT_ERROR,
  CRON_JOB_EXECUTION_TIMEOUT_ERROR,
} from "../../../src/cron/execution-error-constants.js";
import { CRON_WAKE_NOTICE, cronModelTimeout } from "../../../src/shared/cron-model-timeout.js";
import {
  ATTACHMENT_CHECK_NOTICES,
  attachmentCheckFailure,
  IMAGE_REJECTION_NOTICES,
  imageRejection,
  isPrivacyBlockError,
  LEGACY_PRIVACY_BLOCK_NOTICE,
  PRIVACY_BLOCK_NOTICE,
  MODEL_ACCESS_DENIED_NOTICE,
  REQUEST_DENIED_NOTICE,
} from "../../../src/shared/privacy-block.js";
import type { RunFailureCause } from "../../../src/shared/run-failure-notice.js";
import { privacyBlockText } from "../lib/chat/privacy-block-text.ts";
import { formatUiExternalText } from "../lib/format-error.ts";
import { productErrorText } from "../product-branding.ts";
import { formatWebUiIconErrorText } from "./error-presentation.ts";

// Classify only system errors, before branding or translating a historical summary.
export function serviceFailure(summary: string, locale: string, cause?: RunFailureCause) {
  if (cause?.privacyBlock) {
    return { kind: "blocked", detail: privacyBlockText(cause.privacyBlock) };
  }
  const display = formatWebUiIconErrorText(summary);
  // Some saved errors have already had only their app name branded.
  const original = display
    .trim()
    .replace(
      /in the (?:Ask ?Pepio|OpenClaw) app(?: or run\s+`openclaw configure`)?\.$/u,
      "in the OpenClaw app or run `openclaw configure`.",
    );
  const matches = (text: string) => original === text || original.endsWith(`: ${text}`);
  const zh = locale.startsWith("zh");
  const check = attachmentCheckFailure(original);
  if (check === "privacy_detector_unavailable") {
    return {
      kind: "attachment-check",
      detail: zh
        ? "隐私检测服务暂时不可用。请先核对已完成的操作，稍后再试。"
        : locale.startsWith("de")
          ? "Die Datenschutzprüfung ist derzeit nicht verfügbar. Prüfen Sie bisherige Aktionen und versuchen Sie es später erneut."
          : ATTACHMENT_CHECK_NOTICES[check],
    };
  }
  if (check === "too_many_parts") {
    return {
      kind: "attachment-limit",
      detail: zh
        ? "对话内容分段或附件数量超出限制。请分批发送，或新建对话后再试。"
        : locale.startsWith("de")
          ? "Zu viele Inhaltsteile oder Anhänge. Senden Sie kleinere Gruppen oder starten Sie einen neuen Chat."
          : ATTACHMENT_CHECK_NOTICES[check],
    };
  }
  if (check === "attachment_analysis_failed") {
    return {
      kind: "attachment-check",
      detail: zh
        ? "附件隐私检查未能完成。请先核对已完成的操作，再稍后重试或更换附件。"
        : locale.startsWith("de")
          ? "Die Datenschutzprüfung des Anhangs ist fehlgeschlagen. Prüfen Sie bisherige Aktionen und versuchen Sie es später erneut oder ersetzen Sie den Anhang."
          : ATTACHMENT_CHECK_NOTICES[check],
    };
  }
  if (matches("Automation not found") || matches("Automation not found.")) {
    return {
      kind: "scheduled",
      detail: zh
        ? "当前会话找不到该任务。请在创建任务的对话或“自动化”中核对，避免重复创建。"
        : locale.startsWith("de")
          ? "Aufgabe hier nicht gefunden. Bitte im ursprünglichen Chat oder unter Automatisierungen prüfen."
          : "Task not found here. Check the original chat or Automations before creating another task.",
    };
  }
  if (
    matches(
      "The service rejected this request with multiple images (HTTP 422). Check completed actions and try smaller batches of images in this conversation.",
    )
  ) {
    return {
      kind: "blocked",
      detail: zh
        ? "服务拒绝了本次包含多张图片的请求（HTTP 422）。请先核对已完成的操作，再在当前对话中分批上传图片。"
        : locale.startsWith("de")
          ? "Die Anfrage mit mehreren Bildern wurde abgelehnt (HTTP 422). Prüfen Sie bisherige Aktionen und laden Sie kleinere Bildgruppen hoch."
          : original,
    };
  }
  const timeout = Object.entries(cronModelTimeout).find(([, message]) => matches(message));
  if (timeout || /^(?:HTTP )?504(?: Gateway Timeout)?$/iu.test(original)) {
    const retried = timeout?.[0] === "exhausted";
    const skipped = timeout?.[0] === "unsafe";
    return {
      kind: timeout ? "scheduled" : "timeout",
      detail: zh
        ? `模型服务响应超时（HTTP 504）。${retried ? "已重试一次，仍超时。" : skipped ? "已跳过自动重试。" : timeout ? "未立即重试。" : ""}请先核对已完成的操作，避免重复发送或写入。`
        : locale.startsWith("de")
          ? `Zeitüberschreitung beim Modelldienst (HTTP 504). ${retried ? "Ein erneuter Versuch ist fehlgeschlagen. " : skipped ? "Automatische Wiederholung übersprungen. " : timeout ? "Kein sofortiger Neuversuch. " : ""}Bitte bereits ausgeführte Aktionen prüfen.`
          : (timeout?.[1] ??
            "Model service timed out (HTTP 504). Check completed actions before retrying."),
    };
  }
  if (
    matches(
      "Scheduled check blocked: unverified write (sheets). Check the affected rows before retrying.",
    )
  ) {
    return {
      kind: "scheduled",
      detail: zh
        ? "未能核实 Google 表格写入结果。部分更改可能已保存，请先核对目标行，避免重复写入。"
        : locale.startsWith("de")
          ? "Änderungen in Google Tabellen sind nicht bestätigt. Prüfen Sie die betroffenen Zeilen vor einem erneuten Versuch."
          : original,
    };
  }
  const lookup =
    /^Scheduled check (blocked: no verified current-run|failed: incomplete or failed) lookup \(([a-z, ]+)\)\. Check access and run history before retrying\.$/u.exec(
      original,
    );
  if (lookup?.[1] && lookup[2]) {
    const failed = lookup[1].startsWith("failed");
    const names: Record<string, string> = {
      github: "GitHub",
      mail: "邮箱",
      sheets: "Google 表格",
      calendar: "日历",
      social: "社交平台",
      telegram: "Telegram",
      whatsapp: "WhatsApp",
      slack: "Slack",
      discord: "Discord",
      automation: "自动化运行历史",
      web: "网页",
      lookup: "数据源",
    };
    const sources = lookup[2]
      .split(", ")
      .map((key) => (zh ? (names[key] ?? key) : key))
      .join(zh ? "、" : ", ");
    return {
      kind: "scheduled",
      detail: zh
        ? `${failed ? "本次查询失败或结果不完整" : "本次未能验证查询结果"}（${sources}）。请检查连接、权限和运行历史后再重试。`
        : locale.startsWith("de")
          ? `${failed ? "Abfrage fehlgeschlagen oder unvollständig" : "Kein bestätigtes Abfrageergebnis"} (${sources}). Vor dem erneuten Versuch Zugriff und Verlauf prüfen.`
          : original,
    };
  }
  if (
    matches(
      "Scheduled task acknowledged instructions without a result. Check the run history before retrying.",
    )
  ) {
    return {
      kind: "scheduled",
      detail: zh
        ? "本次仅确认了指令，未返回任务结果。请先检查运行历史，避免重复操作。"
        : locale.startsWith("de")
          ? "Nur die Anweisung wurde bestätigt. Vor dem erneuten Versuch den Verlauf prüfen."
          : original,
    };
  }
  // Old clients saved the formatted rejection without the numeric HTTP status.
  const saved = /^LLM request rejected: (.+)$/u.exec(original)?.[1]?.replaceAll("\\_", "_");
  const imageError = imageRejection(original) ?? imageRejection(saved, 422);
  const imageReasons = {
    attachment_credential: "图片中含有登录凭据，请移除后重新上传。",
    no_image_text: "未识别到可供隐私检查的文字，请尝试上传更清晰的图片。",
    invalid_image_text: "无法验证图片中的文字，请尝试上传更清晰的图片。",
  };
  for (const key of Object.keys(IMAGE_REJECTION_NOTICES) as Array<
    keyof typeof IMAGE_REJECTION_NOTICES
  >) {
    if (key === imageError || matches(IMAGE_REJECTION_NOTICES[key])) {
      return {
        kind: "blocked",
        detail: zh
          ? `${imageReasons[key]}这条消息不会作为对话历史发送给 AI。`
          : IMAGE_REJECTION_NOTICES[key],
      };
    }
  }
  if (
    saved === "privacy_blocked" ||
    isPrivacyBlockError(original) ||
    matches(PRIVACY_BLOCK_NOTICE) ||
    matches(LEGACY_PRIVACY_BLOCK_NOTICE)
  ) {
    return {
      kind: "blocked",
      detail: zh
        ? "对话或附件中检测到敏感信息，企业策略已阻止本次请求。这条消息不会作为对话历史发送给 AI。"
        : PRIVACY_BLOCK_NOTICE,
    };
  }
  if (matches(MODEL_ACCESS_DENIED_NOTICE)) {
    return {
      kind: "denied",
      detail: zh
        ? "当前账号无权使用所选模型。请刷新模型列表并选择可用模型，或联系管理员申请权限。"
        : MODEL_ACCESS_DENIED_NOTICE,
    };
  }
  const legacyLogin = matches(
    "Couldn't sign in to the AI service. Sign in again under Models in the OpenClaw app or run `openclaw configure`.",
  );
  if (
    matches(REQUEST_DENIED_NOTICE) ||
    (cause?.provider === "vllm" && cause.failoverReason === "auth" && legacyLogin)
  ) {
    return {
      kind: "denied",
      detail: zh
        ? "请检查当前账号的模型访问权限和企业隐私策略。若仅在开启脱敏后出现，请联系管理员核查请求时间和拒绝原因。"
        : "Check your account’s model access and organization policies. If this only happens with masking enabled, ask your administrator to check the denial at the time of the request.",
    };
  }
  if (
    legacyLogin ||
    matches(
      "The AI service isn't accepting your login. Sign in again under Models in the OpenClaw app or run `openclaw configure`.",
    )
  ) {
    return {
      kind: "login",
      detail: zh ? "请检查模型访问权限和登录状态。" : "Check your model access and sign-in status.",
    };
  }
  if (
    cause?.failoverReason === "server_error" &&
    (matches("The AI service is having trouble. Please try again in a moment.") ||
      /^502(?: Bad Gateway|: Bad Gateway)?$/iu.test(original))
  ) {
    return {
      kind: "server_error",
      detail: zh
        ? "模型服务暂时不可用。请稍后重试，重试前先检查已完成的操作。"
        : "The model service is temporarily unavailable. Check completed actions before retrying later.",
    };
  }
  return { kind: "other", detail: productErrorText(display, locale) };
}

/** Translate only known runtime diagnostics. Preserve business summaries and recorded phases. */
export function scheduledFailure(text: string, locale: string) {
  const zh = locale.startsWith("zh"),
    de = locale.startsWith("de");
  if (text.includes(CRON_WAKE_NOTICE)) {
    return {
      kind: "scheduled",
      detail:
        locale.startsWith("zh-TW") || locale.startsWith("zh-Hant")
          ? "任務逾時。等待模型回覆時電腦可能進入休眠，喚醒後仍未完成。重試前請核對已傳送的郵件和已寫入的資料，避免重複操作。"
          : zh
            ? "任务超时。等待模型回复时电脑可能进入了休眠，唤醒后任务仍未完成。重试前请核对已发送的邮件和已写入的数据，避免重复操作。"
            : de
              ? "Zeitüberschreitung. Der Computer war während der Modellanfrage möglicherweise im Ruhezustand. Die Aufgabe blieb nach dem Aufwachen unvollständig. Prüfen Sie vor einem erneuten Versuch gesendete E-Mails und gespeicherte Änderungen."
              : "Task timed out. The computer may have entered sleep while waiting for the model. The task did not finish after wake. Check sent mail and saved changes before retrying.",
    };
  }
  if (text === "Cron job disabled by operator.") {
    return {
      kind: "scheduled",
      detail: zh ? "任务已被手动停用。" : de ? "Aufgabe wurde manuell deaktiviert." : text,
    };
  }
  if (text === "Outside this automation's active hours") {
    return {
      kind: "scheduled",
      detail: zh
        ? "当前不在任务的活跃时段，本次已跳过。"
        : de
          ? "Außerhalb der aktiven Zeiten. Dieser Lauf wurde übersprungen."
          : text,
    };
  }
  // Match the scheduler's complete saved-budget notice, never a free-form report.
  const budget =
    /; this job reached its saved (\d+(?:\.\d+)?)-second timeout\. Set Timeout to (\d+) seconds \(\d+ minutes\) for the next scheduled run; do not immediately retry because external actions may already have completed\.$/u.exec(
      text,
    );
  const reason = budget ? text.slice(0, budget.index) : text;
  const idle = /^LLM idle timeout \((\d+)s\): (?:no model progress|no response from model)$/iu.exec(
    text,
  );
  const phase = / \(last phase: ([^)]+)\)$/u.exec(reason);
  const base = phase ? reason.slice(0, phase.index) : reason;
  if (budget && base !== CRON_JOB_EXECUTION_TIMEOUT_ERROR) {
    return serviceFailure(text, locale);
  }
  const stages = [
    [
      "The request took too long. Check the conversation for any completed work before trying again.",
      "模型请求超时",
      "Zeitüberschreitung bei der Modellanfrage",
      "Model request timed out",
    ],
    [
      STARTUP_INTERRUPTED_ERROR,
      "服务重启中断了任务",
      "Aufgabe durch Neustart unterbrochen",
      "Gateway restart interrupted the task",
    ],
    [
      CRON_SETUP_TIMEOUT_ERROR,
      "任务准备超时",
      "Zeitüberschreitung bei der Vorbereitung",
      "Task setup timed out",
    ],
    [
      CRON_PRE_EXECUTION_TIMEOUT_ERROR,
      "任务执行前停滞",
      "Aufgabe vor der Ausführung blockiert",
      "Task stalled before execution",
    ],
    [
      CRON_JOB_EXECUTION_TIMEOUT_ERROR,
      "任务执行超时",
      "Zeitüberschreitung bei der Ausführung",
      "Task execution timed out",
    ],
    [
      "Tool execution timed out with an unknown outcome. Check the current state before repeating the operation.",
      "工具执行超时，结果未知",
      "Zeitüberschreitung beim Werkzeug, Ergebnis unbekannt",
      "Tool timed out with an unknown outcome",
    ],
  ];
  const stage = stages.find((row) => row[0] === base);
  const modelIdle =
    idle ||
    /^model idle timeout\.?$/iu.test(text) ||
    text === "The model did not produce a response before the model idle timeout." ||
    text.startsWith(
      "The model did not produce a response before the model idle timeout. Please try again, or increase `models.providers.",
    );
  if (!stage && !modelIdle) {
    return serviceFailure(text, locale);
  }
  const label =
    stage?.[zh ? 1 : de ? 2 : 3] ??
    (zh
      ? "模型长时间未返回新结果"
      : de
        ? "Zeitüberschreitung ohne Modellfortschritt"
        : "Model idle timeout");
  const duration = idle ? (zh ? "（" + idle[1] + " 秒）" : " (" + idle[1] + "s)") : "";
  const advice = budget
    ? zh
      ? `。本次超时上限为 ${budget[1]} 秒，建议下次运行前将上限改为 ${budget[2]} 秒`
      : de
        ? `. Zeitlimit dieses Laufs: ${budget[1]} s. Empfehlung für den nächsten Lauf: ${budget[2]} s`
        : `. This run had a ${budget[1]}-second timeout. Consider setting it to ${budget[2]} seconds for the next run`
    : "";
  const last = phase
    ? zh
      ? phase[1] === "model-call-started"
        ? "（已开始请求模型）"
        : "（最后阶段为 " + phase[1] + "）"
      : de
        ? " (letzte Phase " + phase[1] + ")"
        : phase[0]
    : "";
  return {
    kind: "scheduled",
    detail:
      label +
      duration +
      last +
      advice +
      (zh
        ? "。请先核对运行记录和已完成的操作，避免重复发送或写入。"
        : de
          ? ". Vor einem erneuten Versuch den Verlauf und bereits ausgeführte Aktionen prüfen."
          : ". Check completed actions and run history before retrying."),
  };
}

/** Saved diagnostics still need the normal external-text redaction before display. */
export function formatRunFailure(value: string | null | undefined, locale: string, fallback = "") {
  const text = formatUiExternalText(value);
  return text ? scheduledFailure(text, locale).detail : fallback;
}
