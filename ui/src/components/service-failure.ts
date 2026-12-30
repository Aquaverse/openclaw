import {
  STARTUP_INTERRUPTED_ERROR,
  CRON_SETUP_TIMEOUT_ERROR,
  CRON_PRE_EXECUTION_TIMEOUT_ERROR,
  CRON_JOB_EXECUTION_TIMEOUT_ERROR,
} from "../../../src/cron/execution-error-constants.js";
import { cronModelTimeout } from "../../../src/shared/cron-model-timeout.js";
import {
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
    isPrivacyBlockError(original) ||
    matches(PRIVACY_BLOCK_NOTICE) ||
    matches(LEGACY_PRIVACY_BLOCK_NOTICE)
  ) {
    return {
      kind: "blocked",
      detail: zh
        ? "企业策略已阻止本次请求。这条消息不会作为对话历史发送给 AI。"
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
  const idle = /^LLM idle timeout \((\d+)s\): (?:no model progress|no response from model)$/iu.exec(
    text,
  );
  const phase = / \(last phase: ([^)]+)\)$/u.exec(text);
  const base = phase ? text.slice(0, phase.index) : text;
  const stages = [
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
  const last = phase
    ? zh
      ? "（最后阶段为 " + phase[1] + "）"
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
