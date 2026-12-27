/* @vitest-environment jsdom */

import type { ControlUiComponentHandle } from "openclaw/plugin-sdk/control-ui";
import { expect, it, vi } from "vitest";
import { createConnectionsPage } from "./connections-page.ts";
import { lazyRailView } from "./rail-view.ts";

it.each(["direct", "deferred"])("connections updates (%s)", async (mode) => {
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

  const view =
    mode === "direct" ? createConnectionsPage() : lazyRailView(async () => createConnectionsPage());
  if (mode === "deferred") {
    const stale = view(container, context(true));
    stale?.dispose?.();
  }
  const mounted = view(container, context(mode === "direct"));
  if (mode === "deferred") {
    mounted?.update?.(context(true));
    await vi.waitFor(() => expect(mountAppsConnections).toHaveBeenCalledOnce());
  }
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
      gmailWritePermissions: "Write and delete permissions",
      gmailAccessDraftsAction: "Access drafts",
      gmailAccessLabelsAction: "Access labels",
      gmailSearchAction: "Search emails",
      gmailReadAction: "Read emails",
      gmailDraftAction: "Save drafts",
      gmailManageLabelsAction: "Apply or remove existing labels (creation unavailable)",
      gmailMarkReadAction: "Mark as read or unread",
      gmailImportAction: "Import emails",
      gmailSendAction: "Send emails",
      gmailTrashAction: "Move emails to or from trash",
      gmailPolicyAllow: "Always allow",
      gmailPolicyAsk: "Ask every time",
      gmailPolicyDeny: "Deny",
      gmailExecutionPolicy: "Execution policy",
      gmailGoogleAccess: "Google access",
      gmailAuthorized: "Google authorized",
      gmailNeedsAdditionalAccess: "Needs additional Google access",
      gmailAddAccess: "Add access",
      googleFirstHint:
        "Review the account and permissions on Google. If a checkbox appears, select the access you need before choosing Continue. If Google limits access to test users, ask the app administrator to check your account on the test list.",
      googleMoreHint:
        "Choose the same Google account. Select the requested access if a checkbox appears, then choose Continue. Without a checkbox, review and choose Continue. Done only closes the details. If your organization blocks access, contact your Google Workspace administrator.",
      googleSharedGrant: "One Google grant covers the actions below.",
      googleWaiting: "Waiting for Google authorization. Finish in your browser.",
      googleCancel: "Cancel authorization",
      googleSkipped:
        "Signed in to Google, but some requested access is missing. Check your account and add access.",
      googleExpired:
        "Google authorization timed out. If Google blocked access, check the account with your administrator. Otherwise, try again.",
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
      googleRefreshFailed: "Access refresh failed. Retry or add access.",
      googlePermissionsDescription:
        "Manage Ask Pepio's execution policy and Google access for this service. Policy changes do not reauthorize Google; additional authorization is requested only when access is missing.",
      googleReadPermissions: "Read permissions",
      googleWritePermissions: "Write and delete permissions",
      googleAccessFiles: "Access files",
      googleViewSharing: "View sharing permissions",
      googleCreatePrivateFiles: "Create or upload private files",
      googleCreateSharedFiles: "Create or upload files that may be shared",
      googleUpdatePrivateFiles: "Update private files",
      googleUpdateSharedFiles: "Update shared files",
      googleTrashFiles: "Trash or restore files",
      googleManageSharing: "Manage sharing permissions and move files",
      googleDeleteFiles: "Delete files permanently",
      googleAccessSpreadsheets: "Access spreadsheets",
      googleCreateSpreadsheets: "Create spreadsheets",
      googleUpdatePrivateSpreadsheetValues: "Update private spreadsheet values",
      googleUpdateSharedSpreadsheetValues: "Update shared spreadsheet values",
      googleEditPrivateSpreadsheets: "Edit private spreadsheets",
      googleEditSharedSpreadsheets: "Edit shared spreadsheets",
      googleClearSpreadsheetValues: "Clear cell values",
      googleAccessDocuments: "Access documents",
      googleCreateDocuments: "Create documents",
      googleEditPrivateDocuments: "Edit private documents",
      googleEditSharedDocuments: "Edit shared documents",
      disconnectAll: "Disconnect all accounts",
      slack: "Slack",
      slackDescription: "Connect Slack workspaces and messages.",
      slackBotIdentity: "Bot identity",
      slackPersonalIdentity: "Personal account",
      github: "GitHub",
      githubDescription:
        "Chats and scheduled tasks use your connected GitHub account first to read and search repositories, including private repositories it can access.",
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
      gmailWritePermissions: "写入与删除权限",
      gmailAccessDraftsAction: "访问草稿",
      gmailAccessLabelsAction: "访问标签",
      gmailSearchAction: "搜索邮件",
      gmailReadAction: "读取邮件",
      gmailDraftAction: "保存草稿",
      gmailManageLabelsAction: "为邮件添加或移除已有标签（不支持新建）",
      gmailMarkReadAction: "标记为已读或未读",
      gmailImportAction: "导入邮件",
      gmailSendAction: "发送邮件",
      gmailTrashAction: "移入或移出回收站",
      gmailPolicyAllow: "始终允许",
      gmailPolicyAsk: "每次询问",
      gmailPolicyDeny: "拒绝",
      gmailExecutionPolicy: "执行策略",
      gmailGoogleAccess: "Google 权限",
      gmailAuthorized: "Google 已授权",
      gmailNeedsAdditionalAccess: "需要补充 Google 授权",
      gmailAddAccess: "补充授权",
      googleFirstHint:
        "在 Google 页面核对账号和权限。如果有复选框，请勾选需要的权限，再点“继续”。若 Google 提示仅限测试用户，请联系应用管理员确认该账号是否在测试名单中。",
      googleMoreHint:
        "请选择原来的 Google 账号。如有复选框，请勾选所需权限。没有复选框时，核对权限后点“继续”。详情里的“完成”只会关闭说明。若组织策略禁止访问，请联系 Google Workspace 管理员。",
      googleSharedGrant: "下列操作共用一项 Google 授权，只需补充一次。",
      googleWaiting: "正在等待 Google 授权，请在浏览器中完成。",
      googleCancel: "取消授权流程",
      googleSkipped: "已登录 Google，但未获得全部所需权限。请核对账号并补充授权。",
      googleExpired:
        "Google 授权已超时。若浏览器提示访问受限，请先核对账号并联系管理员。否则请重新授权。",
      googleDrive: "Google Drive",
      googleDriveDescription: "连接 Google Drive，查找和管理文件。仅支持一个账户。",
      googleSheets: "Google Sheets",
      googleSheetsDescription: "连接 Google Sheets，读取、创建和编辑电子表格。仅支持一个账户。",
      googleDocs: "Google Docs",
      googleDocsDescription: "连接 Google Docs，读取、创建和编辑文档。仅支持一个账户。",
      googleSingleAccount: "支持一个账户",
      googleRefreshFailed: "授权刷新失败，请重试或补充授权",
      googlePermissionsDescription:
        "管理 Ask Pepio 在此 Google 服务中的执行策略和 Google 授权。修改执行策略不会重新授权；仅在缺少权限时补充授权。",
      googleReadPermissions: "读取权限",
      googleWritePermissions: "写入与删除权限",
      googleAccessFiles: "访问文件",
      googleViewSharing: "查看共享权限",
      googleCreatePrivateFiles: "创建或上传私有文件",
      googleCreateSharedFiles: "创建或上传可能共享的文件",
      googleUpdatePrivateFiles: "更新私有文件",
      googleUpdateSharedFiles: "更新共享文件",
      googleTrashFiles: "移入回收站或恢复文件",
      googleManageSharing: "管理共享权限和移动文件",
      googleDeleteFiles: "永久删除文件",
      googleAccessSpreadsheets: "访问电子表格",
      googleCreateSpreadsheets: "创建电子表格",
      googleUpdatePrivateSpreadsheetValues: "更新私有电子表格内容",
      googleUpdateSharedSpreadsheetValues: "更新共享电子表格内容",
      googleEditPrivateSpreadsheets: "编辑私有电子表格",
      googleEditSharedSpreadsheets: "编辑共享电子表格",
      googleClearSpreadsheetValues: "清空单元格内容",
      googleAccessDocuments: "访问文档",
      googleCreateDocuments: "创建文档",
      googleEditPrivateDocuments: "编辑私有文档",
      googleEditSharedDocuments: "编辑共享文档",
      disconnectAll: "断开所有账户",
      slack: "Slack",
      slackDescription: "连接 Slack 工作区和消息。",
      slackBotIdentity: "机器人身份",
      slackPersonalIdentity: "个人账号身份",
      github: "GitHub",
      githubDescription:
        "对话和定时任务会优先使用你连接的 GitHub 账号读取和搜索仓库，包括该账号有权访问的私有仓库。",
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
