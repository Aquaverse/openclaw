/* @vitest-environment jsdom */

import type { ControlUiComponentHandle } from "openclaw/plugin-sdk/control-ui";
import { expect, it, vi } from "vitest";
import { createConnectionsPage } from "./connections-page.ts";

it("mounts the host-owned connections surface and follows locale and presentation updates", () => {
  const update = vi.fn();
  const dispose = vi.fn();
  const mountAppsConnections = vi.fn(
    () => ({ update, dispose }) as ControlUiComponentHandle<unknown>,
  );
  const host = {
    locale: "en-US",
    components: { mountAppsConnections },
  };
  const container = document.createElement("div");
  const controller = new AbortController();
  const context = (presented: boolean) =>
    ({
      host,
      signal: controller.signal,
      props: {},
      presented,
      mountDefault: () => () => undefined,
    }) as never;

  const mounted = createConnectionsPage()(container, context(true));
  expect(mountAppsConnections).toHaveBeenCalledWith(container, {
    title: "Apps & connections",
    subtitle:
      "Manage your accounts, messaging channels, and the connections your assistant can use.",
    copy: {
      myConnections: "My connections",
      capabilities: "Capabilities",
      companyCatalog: "Company catalog",
      mail: "Mail",
      mailDescription: "Manage email accounts and mail access.",
      gmail: "Gmail",
      gmailDescription:
        "Connect Gmail securely with Google OAuth. Multiple accounts are supported.",
      gmailAddAccount: "Add Gmail account",
      gmailPermissionsDescription:
        "Review and update the Google access granted to Ask Pepio for this account.",
      gmailReadPermissions: "Read permissions",
      gmailWritePermissions: "Write permissions",
      gmailSearchAction: "Search emails",
      gmailReadAction: "Read emails",
      gmailDraftAction: "Save drafts",
      gmailSendAction: "Send emails",
      gmailPolicyAllow: "Allow",
      gmailPolicyAsk: "Ask every time",
      gmailPolicyDeny: "Deny",
      gmailExecutionPolicy: "Execution policy",
      gmailGoogleAccess: "Google access",
      gmailAuthorized: "Google authorized",
      gmailNeedsAdditionalAccess: "Needs additional Google access",
      gmailAddAccess: "Add access",
      googleDrive: "Google Drive",
      googleDriveDescription:
        "Connect Google Drive to find and manage files. One account is supported.",
      googleSheets: "Google Sheets",
      googleSheetsDescription:
        "Connect Google Sheets to read, create, and edit spreadsheets. One account is supported.",
      googleDocs: "Google Docs",
      googleDocsDescription:
        "Connect Google Docs to read, create, and edit documents. One account is supported.",
      googleSingleAccount: "One account supported",
      googlePermissionsDescription:
        "Manage Ask Pepio's execution policy and Google access for this service. Policy changes do not reauthorize Google; additional authorization is requested only when access is missing.",
      googleReadPermissions: "Read permissions",
      googleWritePermissions: "Write and delete permissions",
      googleAccessFiles: "Access files",
      googleViewSharing: "View sharing permissions",
      googleManageFiles: "Create, update, move, or delete files",
      googleManageSharing: "Manage sharing permissions",
      googleAccessSpreadsheets: "Access spreadsheets",
      googleCreateSpreadsheets: "Create spreadsheets",
      googleEditSpreadsheets: "Edit or clear spreadsheet content",
      googleAccessDocuments: "Access documents",
      googleCreateDocuments: "Create documents",
      googleEditDocuments: "Edit documents",
      disconnectAll: "Disconnect all accounts",
      slack: "Slack",
      slackDescription: "Connect Slack workspaces and messages.",
      slackBotIdentity: "Bot identity",
      slackPersonalIdentity: "Personal account",
      github: "GitHub",
      githubDescription: "Manage my GitHub connection.",
      fireflies: "Fireflies",
      firefliesDescription: "Authorize Fireflies to read meeting notes and transcripts.",
      whatsapp: "WhatsApp",
      whatsappDescription: "Connect a WhatsApp messaging channel.",
      telegram: "Telegram",
      telegramDescription: "Connect Telegram bots and messages.",
      moreChannels: "More channels",
      moreChannelsDescription: "Select another available messaging channel.",
      connected: "Connected",
      needsAttention: "Needs attention",
      notConnected: "Not connected",
      connect: "Connect",
      add: "Add",
      manage: "Manage",
      view: "View",
      select: "Select",
      multipleAccounts: "Multiple accounts supported",
      selectChannel: "Select a channel",
      lastSynced: "Last synced",
      providedByAskPepio: "provided by Ask Pepio",
      disconnect: "Disconnect…",
      saveToSent: "Save to Sent folder",
    },
    presented: true,
  });

  host.locale = "zh-CN";
  mounted?.update?.(context(false));
  expect(update).toHaveBeenCalledWith({
    title: "应用与连接",
    subtitle: "管理你的账户、消息频道，以及智能助理可以使用的连接。",
    copy: {
      myConnections: "我的连接",
      capabilities: "工作能力",
      companyCatalog: "企业目录",
      mail: "邮箱",
      mailDescription: "管理邮箱账户和收发邮件能力。",
      gmail: "Gmail",
      gmailDescription: "通过 Google 安全授权连接 Gmail，支持多个账户。",
      gmailAddAccount: "添加 Gmail 账户",
      gmailPermissionsDescription: "查看并更新此账户授权给 Ask Pepio 的 Google 访问权限。",
      gmailReadPermissions: "读取权限",
      gmailWritePermissions: "写入权限",
      gmailSearchAction: "搜索邮件",
      gmailReadAction: "读取邮件",
      gmailDraftAction: "保存草稿",
      gmailSendAction: "发送邮件",
      gmailPolicyAllow: "允许",
      gmailPolicyAsk: "每次询问",
      gmailPolicyDeny: "拒绝",
      gmailExecutionPolicy: "执行策略",
      gmailGoogleAccess: "Google 权限",
      gmailAuthorized: "Google 已授权",
      gmailNeedsAdditionalAccess: "需要补充 Google 授权",
      gmailAddAccess: "补充授权",
      googleDrive: "Google Drive",
      googleDriveDescription: "连接 Google Drive，查找和管理文件。仅支持一个账户。",
      googleSheets: "Google Sheets",
      googleSheetsDescription: "连接 Google Sheets，读取、创建和编辑电子表格。仅支持一个账户。",
      googleDocs: "Google Docs",
      googleDocsDescription: "连接 Google Docs，读取、创建和编辑文档。仅支持一个账户。",
      googleSingleAccount: "支持一个账户",
      googlePermissionsDescription:
        "管理 Ask Pepio 在此 Google 服务中的执行策略和 Google 授权。修改执行策略不会重新授权；仅在缺少权限时补充授权。",
      googleReadPermissions: "读取权限",
      googleWritePermissions: "写入与删除权限",
      googleAccessFiles: "访问文件",
      googleViewSharing: "查看共享权限",
      googleManageFiles: "创建、更新、移动或删除文件",
      googleManageSharing: "管理共享权限",
      googleAccessSpreadsheets: "访问电子表格",
      googleCreateSpreadsheets: "创建电子表格",
      googleEditSpreadsheets: "编辑或清除电子表格内容",
      googleAccessDocuments: "访问文档",
      googleCreateDocuments: "创建文档",
      googleEditDocuments: "编辑文档",
      disconnectAll: "断开所有账户",
      slack: "Slack",
      slackDescription: "连接 Slack 工作区和消息。",
      slackBotIdentity: "机器人身份",
      slackPersonalIdentity: "个人账号身份",
      github: "GitHub",
      githubDescription: "管理我的 GitHub 连接。",
      fireflies: "Fireflies",
      firefliesDescription: "授权 Fireflies 账户，读取会议总结和完整记录。",
      whatsapp: "WhatsApp",
      whatsappDescription: "连接 WhatsApp 消息频道。",
      telegram: "Telegram",
      telegramDescription: "连接 Telegram 机器人和消息。",
      moreChannels: "更多渠道",
      moreChannelsDescription: "选择其他可用的消息渠道。",
      connected: "已连接",
      needsAttention: "需要处理",
      notConnected: "未连接",
      connect: "连接",
      add: "添加",
      manage: "管理",
      view: "查看",
      select: "选择",
      multipleAccounts: "支持多个账户",
      selectChannel: "选择频道",
      lastSynced: "最近同步",
      providedByAskPepio: "由 Ask Pepio 提供",
      disconnect: "断开…",
      saveToSent: "保存到发件箱",
    },
    presented: false,
  });

  mounted?.dispose?.();
  expect(dispose).toHaveBeenCalledOnce();
});
