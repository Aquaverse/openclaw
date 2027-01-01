import {
  DEFAULT_LOCALE,
  RTL_LOCALES,
  SUPPORTED_LOCALES,
  isSupportedLocale,
  resolveNavigatorLocale,
  type Locale,
} from "../../../../src/shared/control-ui-locale.ts";
import { getOrCreatePromise } from "../../../../src/shared/lazy-promise.ts";
import { getSafeLocalStorage } from "../../local-storage.ts";
import { brandProductText, productSettingsCopy } from "../../product-branding.ts";
import { en } from "../locales/en.ts";
import { getLazyLocaleCatalog } from "./locale-catalog.ts";
import { loadLazyLocaleTranslation } from "./registry.ts";
import type { TranslationMap } from "./types.ts";

function lookupTranslation(map: TranslationMap | undefined, keys: readonly string[]): unknown {
  let value: unknown = map;
  for (const key of keys) {
    if (!value || typeof value !== "object") {
      return undefined;
    }
    value = Reflect.get(value, key);
  }
  return value;
}

type Subscriber = (locale: Locale) => void;
type LocaleLoadRecovery = {
  isUnrecoverableError: (error: unknown) => boolean;
  onUnrecoverableLocaleLoad?: (locale: Locale) => void;
};

export { SUPPORTED_LOCALES, isSupportedLocale };

function syncDocumentLocale(locale: Locale): void {
  if (typeof document === "undefined") {
    return;
  }
  document.documentElement.lang = locale;
  document.documentElement.dir = RTL_LOCALES.includes(locale) ? "rtl" : "ltr";
}

class I18nManager {
  private locale: Locale = DEFAULT_LOCALE;
  private translations: Partial<Record<Locale, TranslationMap>> = { [DEFAULT_LOCALE]: en };
  private subscribers: Set<Subscriber> = new Set();
  // Locale chunks are served by the gateway, so a selection made while disconnected can fail.
  // Preserve the target for the next connected transition; otherwise the chrome silently stays
  // in the old language forever.
  private pendingLocale: Locale | null = null;
  private pendingLocaleShouldPersist = true;
  // Only the latest selection may update retry state or become active after an async chunk load.
  private localeRequestGeneration = 0;
  private localeChange: Promise<void> | undefined;
  // One chunk import per locale may be active. Settlement removes it so a
  // disconnected/failed load remains retryable on the next connected transition.
  private inFlightLocaleLoads = new Map<Locale, Promise<TranslationMap | null>>();
  private localeLoadRecovery: LocaleLoadRecovery | undefined;
  private observedNamespaceLoads = new WeakSet<Promise<void>>();

  constructor() {
    this.loadLocale();
  }

  private readStoredLocale(): string | null {
    try {
      return getSafeLocalStorage()?.getItem("openclaw.i18n.locale") ?? null;
    } catch {
      return null;
    }
  }

  private persistLocale(locale: Locale | null) {
    const storage = getSafeLocalStorage();
    if (!storage) {
      return;
    }
    try {
      if (locale === null) {
        storage.removeItem("openclaw.i18n.locale");
      } else {
        storage.setItem("openclaw.i18n.locale", locale);
      }
    } catch {
      // Ignore storage write failures in private/blocked contexts.
    }
  }

  private loadLocale() {
    const saved = this.readStoredLocale();
    const shouldPersist = isSupportedLocale(saved);
    const locale = shouldPersist ? saved : this.getSystemLocale();
    if (locale === DEFAULT_LOCALE) {
      this.locale = DEFAULT_LOCALE;
      syncDocumentLocale(DEFAULT_LOCALE);
      if (!shouldPersist) {
        this.persistLocale(null);
      }
      return;
    }
    void (this.localeChange = this.applyLocale(locale, false, shouldPersist));
  }

  public getLocale(): Locale {
    return this.locale;
  }

  public getRequestedLocale(): Locale {
    return this.pendingLocale ?? this.locale;
  }

  public async prepareLocale(): Promise<void> {
    // A pending selection prepares its target before publishing. Prepare only
    // the active catalog here; later registrations retain their lazy boundary.
    const preparation = this.prepareCatalog(this.locale);
    let change;
    do {
      change = this.localeChange;
      await Promise.all([preparation, change]);
    } while (change !== this.localeChange);
  }

  private prepareCatalog(locale: Locale): Promise<void> | undefined {
    return getLazyLocaleCatalog(this.translations[locale]!)?.prepare(
      this.translations[DEFAULT_LOCALE]!,
    );
  }

  public getSystemLocale(): Locale {
    const language =
      typeof globalThis.navigator?.language === "string" ? globalThis.navigator.language : null;
    return resolveNavigatorLocale(language ?? "");
  }

  public setLocale(locale: Locale) {
    return (this.localeChange = this.applyLocale(locale, false, true));
  }

  public useSystemLocale() {
    return (this.localeChange = this.applyLocale(this.getSystemLocale(), false, false));
  }

  private async applyLocale(locale: Locale, retrying: boolean, shouldPersist: boolean) {
    const requestGeneration = ++this.localeRequestGeneration;
    const needsTranslationLoad = locale !== DEFAULT_LOCALE && !this.translations[locale];
    if (!shouldPersist) {
      // System mode is an unset preference. Clear it before any async chunk
      // load so a failed load cannot resurrect the previous explicit locale.
      this.persistLocale(null);
    }
    if (this.locale === locale && !needsTranslationLoad) {
      this.pendingLocale = null;
      if (shouldPersist) {
        this.persistLocale(locale);
      }
      return;
    }

    if (locale !== DEFAULT_LOCALE) {
      this.pendingLocale = locale;
      this.pendingLocaleShouldPersist = shouldPersist;
      try {
        if (needsTranslationLoad) {
          const translation = await getOrCreatePromise(
            this.inFlightLocaleLoads,
            locale,
            () => loadLazyLocaleTranslation(locale),
            { evictOnSettled: true },
          );
          if (!translation) {
            return;
          }
          this.translations[locale] = translation;
        }
        await this.prepareCatalog(locale);
      } catch (e) {
        const isCurrentRequest = this.localeRequestGeneration === requestGeneration;
        if (retrying && isCurrentRequest && this.localeLoadRecovery?.isUnrecoverableError(e)) {
          if (shouldPersist) {
            this.persistLocale(locale);
          }
          this.localeLoadRecovery.onUnrecoverableLocaleLoad?.(locale);
        }
        console.error(`Failed to load locale: ${locale}`, e);
        return;
      }
    }

    if (this.localeRequestGeneration !== requestGeneration) {
      return;
    }
    this.pendingLocale = null;
    this.locale = locale;
    syncDocumentLocale(locale);
    if (shouldPersist) {
      this.persistLocale(locale);
    }
    this.notify();
  }

  public retryPendingLocale(): void {
    if (this.pendingLocale === null || this.pendingLocale === this.locale) {
      return;
    }
    const target = this.pendingLocale;
    const shouldPersist = this.pendingLocaleShouldPersist;
    this.pendingLocale = null;
    void (this.localeChange = this.applyLocale(target, true, shouldPersist));
  }

  public setLocaleLoadRecovery(recovery: LocaleLoadRecovery | undefined): void {
    // Keep this leaf independent of app-level stale-chunk policy; the app injects both the
    // error classifier and guarded recovery action.
    this.localeLoadRecovery = recovery;
  }

  public registerTranslation(locale: Locale, map: TranslationMap) {
    this.translations[locale] = map;
  }

  public subscribe(sub: Subscriber) {
    this.subscribers.add(sub);
    return () => this.subscribers.delete(sub);
  }

  private notify() {
    this.subscribers.forEach((sub) => sub(this.locale));
  }

  private lookupActive(keys: readonly string[]): unknown {
    const catalog = this.translations[this.locale];
    const value = lookupTranslation(catalog, keys);
    if (value !== undefined || !catalog) {
      return value;
    }
    const namespace = keys[0]!;
    const load = getLazyLocaleCatalog(catalog)?.load(namespace);
    if (load && !this.observedNamespaceLoads.has(load)) {
      this.observedNamespaceLoads.add(load);
      void load.then(
        () => {
          if (this.translations[this.locale] === catalog) {
            this.notify();
          }
        },
        (error: unknown) => console.error(`Failed to load locale namespace: ${namespace}`, error),
      );
    }
    return value;
  }

  public translateActive(key: string): string | undefined {
    const value = this.lookupActive(key.split("."));
    return typeof value === "string"
      ? brandProductText(productSettingsCopy(key, value, this.locale))
      : undefined;
  }

  public t(key: string, params?: Record<string, string>): string {
    const keys = key.split(".");
    let value = this.lookupActive(keys);
    if (value === undefined && this.locale !== DEFAULT_LOCALE) {
      value =
        chineseFallbacks[this.locale]?.[key] ??
        lookupTranslation(this.translations[DEFAULT_LOCALE], keys);
    }

    if (typeof value !== "string") {
      return key;
    }

    const copy = brandProductText(productSettingsCopy(key, value, this.locale));
    if (params) {
      // ?? not ||: an empty-string param is a provided value (render empty),
      // while a missing param keeps the visible {placeholder} for debugging.
      return copy.replace(/\{(\w+)\}/g, (_, k) => params[k] ?? `{${k}}`);
    }

    return copy;
  }
}

// Canonical translations take precedence as soon as the locale refresh supplies them.
const chineseFallbacks: Partial<Record<Locale, Record<string, string>>> = {
  "zh-CN": {
    "chat.sessionSharing.localOnly": "请先关闭之前的本地链接，再创建分享链接。",
    "chat.sessionSharing.publishSnapshot": "创建只读分享链接？",
    "chat.sessionSharing.updateSnapshot": "更新分享内容",
    "chat.sessionSharing.createAndCopy": "创建并复制分享链接",
    "chat.sessionSharing.updateAndCopy": "更新并复制新链接",
    "chat.sessionSharing.snapshotCopyFailed": "分享链接已生成，请在分享菜单中手动复制。",
    "chat.sessionSharing.snapshotRunning": "助手正在回复，尚未开始分享。请等回复结束后再试。",
    "chat.sessionSharing.snapshotNotice":
      "请检查下方文字是否包含隐私信息。任何持有个人分享链接的人都能阅读。工作区链接仅限已登录的同一工作区有效成员阅读。更新后旧链接失效。附件和之后的消息不会分享，撤销链接无法收回已保存的副本。",
    "chat.sessionSharing.snapshotChanged": "对话已变化，请重新预览后分享。",
    "chat.sessionSharing.snapshotPolicyUnavailable":
      "暂时无法验证隐私策略，请重新打开分享菜单后重试。",
    "chat.sessionSharing.snapshotRestricted": "工作区策略禁止分享此内容。",
    "chat.sessionSharing.emptySnapshot": "没有可分享的对话文字。",
    "chat.sessionSharing.largeSnapshot": "对话超过 20 MB 的分享上限。",
    "chat.attachments.previewAuth": "请重新登录后预览文件。",
    "chat.attachments.previewDenied": "此文件的访问权限受限。",
    "chat.attachments.previewNetwork": "预览加载失败，请检查网络后重试。",
    "configForm.channelDescriptions.a2a": "通过 A2A v1.0 协议连接外部智能体。",
    "configForm.channelDescriptions.buzz": "将智能体连接到 Buzz 团队聊天室。",
    "configForm.channelDescriptions.discord": "目前已提供完善的 Discord 支持。",
    "configForm.channelDescriptions.googlechat":
      "通过 HTTP Webhook 连接 Google Workspace Chat 应用。",
    "configForm.channelDescriptions.imessage":
      "通过 imsg 桥接本机的 iMessage 和短信。启用私有 API 后还可执行相应的消息操作。",
    "configForm.channelDescriptions.qa-channel": "模拟 Slack 消息传输，用于自动化测试。",
    "configForm.channelDescriptions.synology-chat":
      "连接群晖 NAS 上的 Synology Chat，使用完整的智能体功能。",
    "tabs.skills": "技能",
    "tabs.device": "此 Mac",
    "nav.settingsGroupDevice": "此 Mac",
    "approvalHistory.actions.readGmail": "读取 Gmail 邮件",
    "approvalHistory.actions.draftGmail": "保存 Gmail 草稿",
    "approvalHistory.actions.manageLabels": "添加或移除已有的 Gmail 标签",
    "approvalHistory.actions.markRead": "将 Gmail 邮件标为已读或未读",
    "approvalHistory.actions.importGmail": "将邮件导入 Gmail",
    "approvalHistory.actions.trashGmail": "将 Gmail 邮件移入或移出回收站",
    "approvalHistory.actions.sendEmail": "发送邮件",
    "approvalHistory.actions.docs": "访问 Google 文档",
    "approvalHistory.actions.sheets": "访问 Google 表格",
    "approvalHistory.actions.drive": "访问 Google 云端硬盘文件",
    "approvalHistory.actions.drafts": "访问 Gmail 草稿",
    "approvalHistory.actions.labels": "访问 Gmail 标签",
    "chat.composer.capabilitiesHeading": "能力与工具",
    "newSession.workspaceOrProject": "工作区或项目",
    "chat.composer.attachmentsAndTools": "添加附件或管理能力与工具（技能、插件、网页搜索）",
    "custodian.quick.gatewayStatus": "检查网关状态",
    "custodian.quick.talk": "与我的智能体对话",
    "custodian.quick.changes": "查看最近变更",
    "custodian.quick.health": "检查渠道状态",
    "custodian.quick.setup": "开始设置",
    "custodian.quick.model": "选择智能体模型",
    "custodian.quick.config": "检查配置",
    "custodian.quick.update": "查看更新",
    "custodian.quick.header": "快捷操作",
    "custodian.quick.prompt": "需要我做什么？",

    "agentTools.githubVerifyLogin": "请重新连接 GitHub 账号。",
    "agentTools.githubRefreshExpired": "GitHub 授权已过期，请重新连接。",
    "profilePage.email.authError":
      "用户名或密码验证失败。请核对登录用户名格式、密码或应用专用密码。",
    "profilePage.email.tlsError":
      "安全连接失败，可能是证书不受信任或加密协议不匹配。请核对服务器地址、端口和证书。",
    "profilePage.email.gmailHint":
      "请使用完整 Gmail 地址，开启两步验证并使用应用专用密码，也可通过 Google 授权连接 Gmail。",
    "profilePage.email.connectionUnknown":
      "服务器未提供具体原因。请检查主机、端口、登录名和邮箱是否已开启该协议。",
    "profilePage.email.customFrom": "自定义发件人地址（需要邮件系统支持）",
    "profilePage.email.smtpGreetingTimeout":
      "等待服务器欢迎信息超时，尚未开始登录。请检查网络、VPN 或代理，以及 SMTP 端口和安全协议。",
    "profilePage.email.smtpModeError":
      "请检查 SMTP 安全协议。通常 587 端口使用 STARTTLS，465 端口使用 SSL/TLS。",
    "profilePage.email.mailNetworkError": "连接中断，请检查网络、VPN 或代理后重试。",
    "agentTools.githubRenewalWarning":
      "当前 GitHub 授权仍可用。自动续期异常，请在到期前重新连接，以免影响定时任务。",
    "agentTools.githubRefreshFailed": "无法确认 GitHub 续期结果，请重新连接此账号以恢复访问。",
    "agentTools.githubRefreshRefreshing": "GitHub 正在等待续期，请检查网络或代理。系统会自动重试。",
    "agentTools.githubVerifyAccess":
      "暂时无法验证已连接的 GitHub 账号。请检查网络或代理后重试。如果已撤销授权，请重新连接。",
    "configForm.channelPolicy.tokenRevoked": "账号授权已撤销，请在「应用与连接」中重新连接该账号。",
    "cron.form.runOnceNow": "创建并立即运行一次",
    "configForm.channelPolicy.contextVisibility.label": "上下文可见性",
    "configForm.channelPolicy.contextVisibility.help":
      "设置智能体能看到的引用内容。全部（all）保留所有上下文，白名单（allowlist）只保留名单内发送者的内容。允许直接引用（allowlist_quote）还会保留被直接引用或回复的消息，无论发送者是否在名单内。",
    "configForm.channelPolicy.dmPolicy.label": "私聊策略",
    "configForm.channelPolicy.dmPolicy.help":
      "设置谁能私聊智能体。配对（pairing）需批准新发送者，白名单（allowlist）仅允许指定用户，开放（open）允许所有人，禁用（disabled）关闭私聊。",
    "configForm.channelPolicy.groupPolicy.label": "群组策略",
    "configForm.channelPolicy.groupPolicy.help":
      "设置哪些群组可以使用智能体。选择群组白名单（allowlist）时仅允许指定范围，开放（open）允许所有群组，禁用（disabled）关闭群聊。",
    "chat.permissions.desktopControlHint":
      "此请求用于查看和操作 Mac 桌面。通过已连接的邮箱或聊天接口读取内容无需授予这些权限。",
    "chat.modelControls.privacy.version": "企业策略 v{version}",
    "chat.modelControls.privacy.pending": "策略同步中",
    "chat.modelControls.privacy.unavailable": "策略未同步",
    "chat.modelControls.privacy.error": "暂时无法获取企业策略，请检查连接后重试。",
    "chat.modelControls.privacy.all": "企业强制脱敏",
    "chat.modelControls.privacy.bodyOnly": "仅正文脱敏",
    "chat.modelControls.privacy.attachmentsOnly": "仅附件脱敏",
    "chat.modelControls.privacy.requiredOnly": "仅强制规则",
    "chat.modelControls.privacy.enabled": "正文和附件脱敏",
    "chat.modelControls.privacy.disabled": "脱敏已关",
    "chat.modelControls.privacy.body": "正文脱敏",
    "chat.modelControls.privacy.attachment": "附件脱敏",
    "chat.modelControls.privacy.showReplacements": "显示隐私保护记录",
    "chat.modelControls.privacy.noticeHelp":
      "在回复下方显示替换明细。本机加密保存当前账号最近 32 次记录。退出后，只有登录同一账号才能查看。",
    "chat.modelControls.privacy.notice": "隐私保护记录",
    "chat.modelControls.privacy.noticeBody": "正文",
    "chat.modelControls.privacy.noticeAttachment": "附件",
    "chat.modelControls.privacy.locked": "企业强制",
    "chat.modelControls.privacy.required": "企业要求正文和附件在转发给模型前脱敏，无法关闭。",
    "chat.modelControls.privacy.help": "仅影响当前会话，从下一条消息起生效。",
    "chat.modelControls.privacy.pasted": "粘贴的文字按正文处理。",
    "chat.modelControls.privacy.always": "始终生效的企业规则",
    "chat.modelControls.privacy.blocks": "正文或附件命中阻止规则，整条消息都不会发送。",
    "chat.modelControls.privacy.mandatory": "正文和附件都会检查企业指定的强制关键词。",
    "chat.modelControls.privacy.rules": "企业处理规则",
    "chat.modelControls.privacy.readonly": "只读",
    "chat.modelControls.privacy.groups.identity": "身份与证件",
    "chat.modelControls.privacy.groups.contact": "联系方式与地址",
    "chat.modelControls.privacy.groups.finance": "金融账户",
    "chat.modelControls.privacy.groups.tax": "税务与社保",
    "chat.modelControls.privacy.groups.credentials": "账号与凭据",
    "chat.modelControls.privacy.groups.network": "网络地址",
    "chat.modelControls.privacy.groups.company": "企业信息",
    "chat.modelControls.privacy.groups.other": "其他类型",
    "chat.modelControls.privacy.replace": "替换",
    "chat.modelControls.privacy.mask": "遮盖",
    "chat.modelControls.privacy.block": "阻止发送",
    "chat.modelControls.privacy.off": "不处理",
    "chat.modelControls.privacy.EMAIL": "电子邮箱",
    "chat.modelControls.privacy.PHONE": "手机号",
    "chat.modelControls.privacy.PERSON": "姓名",
    "chat.modelControls.privacy.ID": "身份证号",
    "chat.modelControls.privacy.CARD": "银行卡号",
    "chat.modelControls.privacy.ADDRESS": "地址",
    "chat.modelControls.privacy.IP": "内网 IP",
    "chat.modelControls.privacy.ACCOUNT": "登录账号",
    "chat.modelControls.privacy.SECRET": "密码和凭据",
    "chat.modelControls.privacy.PUBLIC_KEY": "公钥",
    "chat.modelControls.privacy.PRIVATE_KEY": "私钥",
    "chat.modelControls.privacy.TERM": "企业关键词",
    "chat.modelControls.privacy.ORGANIZATION": "组织名称",
    "chat.modelControls.privacy.DATE_OF_BIRTH": "出生日期",
    "chat.modelControls.privacy.WECHAT_ID": "微信号",
    "chat.modelControls.privacy.US_BANK_NUMBER": "美国银行账号",
    "chat.modelControls.privacy.US_DRIVER_LICENSE": "美国驾照号码",
    "chat.modelControls.privacy.US_SSN": "美国社会保障号",
    "chat.modelControls.privacy.DE_TAX_ID": "德国税号",
    "chat.modelControls.privacy.DE_SV_NUMBER": "德国社会保险号",
    "chat.modelControls.privacy.IBAN_CODE": "国际银行账号",
    "chat.modelControls.privacy.OTHER_IP": "其他 IP",
    "chat.modelControls.privacy.blockedWithReasons":
      "对话或附件中检测到敏感信息，企业策略已阻止本次请求。{reasons}这条消息不会作为对话历史发送给 AI。",
    "chat.modelControls.privacy.blockedBody": "正文命中「{categories}」规则。",
    "chat.modelControls.privacy.blockedAttachment": "附件命中「{categories}」规则。",
    "chat.modelControls.privacy.blockedRequest": "请求命中「{categories}」规则。",
    "chat.modelControls.privacy.ruleSeparator": "」、「",
    "chat.modelControls.privacy.blocked":
      "对话或附件中检测到敏感信息，企业策略已阻止本次请求。这条消息不会作为对话历史发送给 AI。",
    "chat.modelControls.privacy.effortOff": "推理关闭",
    "chat.permissionControls.inheritedFull": "完全访问（无需确认）",
    "cron.errors.cronMinuteRange": "分钟范围为 0–59。",
    "cron.errors.cronHourRange": "小时范围为 0–23。",
    "cron.errors.cronFieldInvalid": "请检查 Cron 各字段的取值和格式。",
    "cron.runEntry.openSession": "查看本次运行的对话",
    "cron.runEntry.sessionUnavailable":
      "无法确认本次运行有可访问的对话。重试前，请按开始时间核对投递状态和目标端的实际记录。",
    "cron.form.localTime": "本地时间",
    "cron.form.dateTimeHelp": "请按本地时区输入日期和时间。",
    "common.disconnectImpact":
      "重新连接前，依赖此连接的对话操作和定时任务可能失败。断开会移除本地访问权限，共用凭据可能保留。如需撤销授权令牌，请前往服务商的安全设置。",
    "common.disconnectChannelImpact":
      "将移除此渠道所有账号的本地配置。依赖此渠道的对话操作和定时任务可能失败。外部凭据和令牌可能仍然有效，请在服务商的安全设置中撤销授权。",
  },
  "zh-TW": {
    "chat.sessionSharing.localOnly": "請先關閉先前的本機連結，再建立分享連結。",
    "chat.sessionSharing.publishSnapshot": "建立唯讀分享連結？",
    "chat.sessionSharing.updateSnapshot": "更新分享內容",
    "chat.sessionSharing.createAndCopy": "建立並複製分享連結",
    "chat.sessionSharing.updateAndCopy": "更新並複製新連結",
    "chat.sessionSharing.snapshotCopyFailed": "連結已建立，請在分享選單中手動複製。",
    "chat.sessionSharing.snapshotRunning": "助理正在回覆，尚未開始分享。請等回覆結束後再試。",
    "chat.sessionSharing.snapshotNotice":
      "請檢查下方文字是否包含隱私資訊。任何持有個人分享連結的人都能閱讀。工作區連結僅限已登入的同一工作區有效成員閱讀。更新後舊連結失效。附件和之後的訊息不會分享，撤銷連結無法收回已儲存的副本。",
    "chat.sessionSharing.snapshotChanged": "對話已變更，請重新預覽後分享。",
    "chat.sessionSharing.snapshotPolicyUnavailable":
      "暫時無法驗證隱私權政策，請重新開啟分享選單後再試。",
    "chat.sessionSharing.snapshotRestricted": "工作區政策禁止分享此內容。",
    "chat.sessionSharing.emptySnapshot": "沒有可分享的對話文字。",
    "chat.sessionSharing.largeSnapshot": "對話超過 20 MB 的分享上限。",
    "configForm.channelDescriptions.a2a": "透過 A2A v1.0 通訊協定連線至外部智慧體。",
    "configForm.channelDescriptions.buzz": "將智慧體連線至 Buzz 團隊聊天室。",
    "configForm.channelDescriptions.discord": "目前已提供完善的 Discord 支援。",
    "configForm.channelDescriptions.googlechat":
      "透過 HTTP Webhook 連線至 Google Workspace Chat 應用程式。",
    "configForm.channelDescriptions.imessage":
      "透過 imsg 串接本機的 iMessage 和簡訊。啟用私有 API 後還能執行對應的訊息操作。",
    "configForm.channelDescriptions.qa-channel": "模擬 Slack 訊息傳輸，用於自動化測試。",
    "configForm.channelDescriptions.synology-chat":
      "連線至 Synology NAS 上的 Synology Chat，使用完整的智慧體功能。",
    "tabs.skills": "技能",
    "tabs.device": "此 Mac",
    "nav.settingsGroupDevice": "此 Mac",
    "approvalHistory.actions.readGmail": "讀取 Gmail 郵件",
    "approvalHistory.actions.draftGmail": "儲存 Gmail 草稿",
    "approvalHistory.actions.manageLabels": "套用或移除現有 Gmail 標籤",
    "approvalHistory.actions.markRead": "將 Gmail 郵件標為已讀或未讀",
    "approvalHistory.actions.importGmail": "將郵件匯入 Gmail",
    "approvalHistory.actions.trashGmail": "將 Gmail 郵件移入或移出垃圾桶",
    "approvalHistory.actions.sendEmail": "傳送郵件",
    "approvalHistory.actions.docs": "存取 Google 文件",
    "approvalHistory.actions.sheets": "存取 Google 試算表",
    "approvalHistory.actions.drive": "存取 Google 雲端硬碟檔案",
    "approvalHistory.actions.drafts": "存取 Gmail 草稿",
    "approvalHistory.actions.labels": "存取 Gmail 標籤",
    "chat.composer.capabilitiesHeading": "能力與工具",
    "newSession.workspaceOrProject": "工作區或專案",
    "chat.composer.attachmentsAndTools": "新增附件或管理能力與工具（技能、外掛、網頁搜尋）",
    "custodian.quick.gatewayStatus": "檢查閘道狀態",
    "custodian.quick.talk": "與我的智慧體對話",
    "custodian.quick.changes": "查看最近變更",
    "custodian.quick.health": "檢查頻道狀態",
    "custodian.quick.setup": "開始設定",
    "custodian.quick.model": "選擇智慧體模型",
    "custodian.quick.config": "檢查設定",
    "custodian.quick.update": "查看更新",
    "custodian.quick.header": "快速操作",
    "custodian.quick.prompt": "需要我做什麼？",

    "chat.modelControls.privacy.effortOff": "推理關閉",
    "chat.permissionControls.inheritedFull": "完全存取（無需確認）",
    "chat.permissions.desktopControlHint":
      "此請求用於查看和操作 Mac 桌面。透過已連接的信箱或聊天服務讀取內容無需授予這些權限。",
    "cron.errors.cronMinuteRange": "分鐘範圍為 0–59。",
    "cron.errors.cronHourRange": "小時範圍為 0–23。",
    "cron.errors.cronFieldInvalid": "請檢查 Cron 各欄位的值和格式。",
    "cron.runEntry.openSession": "查看本次執行的對話",
    "cron.runEntry.sessionUnavailable":
      "無法確認本次執行有可存取的對話。重試前，請依開始時間核對傳送狀態和目標端的實際記錄。",
    "cron.form.localTime": "本機時間",
    "cron.form.dateTimeHelp": "請按本機時區輸入日期和時間。",
    "common.disconnectImpact":
      "重新連線前，依賴此連線的對話操作和排程任務可能失敗。中斷連線會移除本機存取權限，共用憑證可能保留。如需撤銷授權權杖，請前往服務商的安全設定。",
    "common.disconnectChannelImpact":
      "將移除此頻道所有帳號的本機設定。依賴此頻道的對話操作和排程任務可能失敗。外部憑證和權杖可能仍然有效，請在服務商的安全設定中撤銷授權。",
  },
};

export const i18n = new I18nManager();
export const t = (key: string, params?: Record<string, string>) => i18n.t(key, params);
export const translateActive = (key: string) => i18n.translateActive(key);

if (import.meta.env?.MODE === "test") {
  (globalThis as Record<PropertyKey, unknown>)[Symbol.for("openclaw.i18nManagerTestApi")] = {
    createI18nManager() {
      return new I18nManager();
    },
  };
}
