import { productCopyName } from "../../src/shared/product-copy-name.ts";

const configuredProductName = import.meta.env?.VITE_OPENCLAW_PRODUCT_NAME?.trim();

export const productDisplayName = configuredProductName || "OpenClaw";
export const isBrandedProduct = productDisplayName !== "OpenClaw";

const askPepioAssetDirectory = "askpepio";
type ProductPublicAsset =
  | "apple-touch-icon.png"
  | "favicon-32.png"
  | "favicon.ico"
  | "favicon.svg"
  | "manifest.webmanifest";

/** Keep upstream assets intact while branded builds select their own public artwork. */
export function productPublicAssetName<T extends ProductPublicAsset>(
  asset: T,
): T | `askpepio/${T}` {
  return productDisplayName === "Ask Pepio" ? `${askPepioAssetDirectory}/${asset}` : asset;
}

/** Rebrand user-facing copy without changing protocol, type, or storage names. */
export function brandProductText(value: string): string {
  return isBrandedProduct
    ? value.replaceAll("OpenClaw", productCopyName(productDisplayName))
    : value;
}

// Keep third-party setup guides, but don't send branded users to upstream product pages.
export function isUpstreamProductLink(href: string): boolean {
  if (!isBrandedProduct) {
    return false;
  }
  const url = URL.parse(href);
  return Boolean(
    url &&
    (url.hostname === "openclaw.ai" ||
      url.hostname.endsWith(".openclaw.ai") ||
      (url.hostname === "github.com" && /^\/openclaw(?:\/|$)/iu.test(url.pathname))),
  );
}

/** Presentation only. Keep the original name for secret lookups and pairing. */
export function productIdentityLabel(value: string): string {
  if (productDisplayName !== "Ask Pepio") {
    return value;
  }
  switch (value) {
    case "openclaw-macos":
      return "AskPepio · macOS";
    case "openclaw-control-ui":
      return "AskPepio · Web";
    default:
      return value.replace(/^OPENCLAW_EMAIL_(?=[A-F0-9]{32}$)/u, "AskPepio Email · ");
  }
}

/** Localized static copy only, before user values are interpolated. */
export function productSettingsCopy(key: string, value: string, locale = "en"): string {
  if (productDisplayName !== "Ask Pepio") {
    return value;
  }
  if (/openclaw [a-z]/u.test(value)) {
    const zh = locale.startsWith("zh");
    const field = key.split(".").at(-1);
    if (key === "login.failure.pairing.stepDashboard") {
      return zh
        ? "请联系管理员核对设备和所请求的权限，再批准此次配对。"
        : "Ask an administrator to verify the device and requested permissions before approving pairing.";
    }
    if (key === "login.failure.protocol.stepDashboard") {
      return zh
        ? "请确认 AskPepio 和 Gateway 已更新至兼容版本。"
        : "Check that AskPepio and the Gateway are on compatible versions.";
    }
    if (key.endsWith("usageRankedToolIndex.description")) {
      return value.replace(/[^.。]*openclaw tools usage[^.。]*[.。]?/u, "").trim();
    }
    switch (field) {
      case "deliveryModeRequired":
        return zh
          ? "请明确选择投递方式，再保存定时任务。"
          : "Choose a delivery mode before saving this schedule.";
      case "installSavedNotApplied":
        return zh
          ? "{name} 已保存，Gateway 尚未应用。{error} 请处理后重启 AskPepio。"
          : "{name} was saved but not applied by the Gateway. {error} Resolve the issue and restart AskPepio.";
      case "restarting":
        return zh
          ? "Gateway 正在重启。页面将自动重连。"
          : "The Gateway is restarting. This page will reconnect automatically.";
      case "sessionHostingDisabled":
        return zh
          ? "会话托管已停用。请联系配对设备的管理员。"
          : "Session hosting is disabled. Contact the paired device’s administrator.";
      case "setupCodeHint":
        return zh
          ? "请使用 Gateway 连接凭据，设备配对码仅用于配对。"
          : "Use the Gateway credential. Device setup codes are only for pairing.";
      case "stepFindProfile":
        return zh
          ? "请联系管理员核对账号角色。"
          : "Ask an administrator to check your account role.";
      case "chromeExtensionFailed":
        return zh
          ? "扩展设置失败。请检查浏览器扩展后重试。"
          : "Setup failed. Check the browser extension and try again.";
      case "lede":
      case "stepGateway":
      case "stepDashboard":
      case "stepJson":
      case "stepGenerate":
      case "stepPaste":
        return zh
          ? "请在 AskPepio 连接设置中检查 Gateway 地址和凭据。"
          : "Check the Gateway address and credentials in AskPepio connection settings.";
      default:
        if (key.toLowerCase().includes("update") || field === "hostHint") {
          return zh
            ? "请检查 AskPepio 更新状态。如果更新未完成，请联系管理员。"
            : "Check the AskPepio update status. Contact your administrator if the update did not finish.";
        }
    }
  }
  if (key === "chat.progressLabels.lobstering") {
    return locale === "zh-CN"
      ? "处理中"
      : locale === "zh-TW"
        ? "處理中"
        : locale.startsWith("en")
          ? "Working"
          : value;
  }
  if (
    key.startsWith("labsPage.") ||
    /^(?:configHints\.gateway%2E)?openclawId(?:\.|%2E)/iu.test(key)
  ) {
    return value.replace(/\bclaw\b/giu, "AskPepio");
  }
  if (/appearance|theme|lobster|waveHello/i.test(key)) {
    return value
      .replaceAll("Santa Claws", "Pepio Holiday")
      .replace(/\bClawd?\b/gu, "Pepio")
      .replaceAll("龙虾", "吉祥物")
      .replaceAll("龍蝦", "吉祥物")
      .replace(/lobsterdex/giu, "Mascot collection")
      .replace(/\blobster(s?)\b/giu, "mascot$1");
  }
  return value;
}

// Only app-owned instructions are rewritten. Never rewrite a command for execution.
export function productErrorText(value: string, locale = "en"): string {
  if (productDisplayName !== "Ask Pepio") {
    return brandProductText(value);
  }
  const zh = locale.startsWith("zh");
  const text = value
    .replace(/ or run `openclaw (?:configure|logs --follow)`(?: in your terminal)?/gu, "")
    .replace(
      /Ask the Gateway operator to try `openclaw doctor --fix`\./gu,
      "Contact support to check the Gateway.",
    )
    .replace(/Run `openclaw doctor --fix`, then try again\./gu, "Restart AskPepio and try again.")
    .replace(
      /Run `openclaw update`, reconnect it, then run `openclaw node restart` on a headless node before trying again\./gu,
      "Ask the device administrator to update and reconnect it.",
    );
  if (zh && /OpenClaw|Ask ?Pepio/u.test(text)) {
    if (text.includes("This model was not found.")) {
      return "找不到此模型。请在 AskPepio 中打开模型列表，选择其他可用模型。";
    }
    if (text.includes("couldn't read this conversation's history")) {
      return "AskPepio 无法读取对话历史。请保留原始记录并联系技术支持。";
    }
    if (text.includes("open Settings → Logs")) {
      return "AskPepio 未能完成请求。请先检查对话中已完成的操作，再重试。如仍有问题，请联系技术支持。";
    }
  }
  return brandProductText(text);
}
