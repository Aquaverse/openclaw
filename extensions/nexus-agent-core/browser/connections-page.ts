import type { ControlUiView } from "openclaw/plugin-sdk/control-ui";
import { resolveLang, tr } from "../src/i18n.js";

export const NEXUS_CONNECTIONS_PAGE_ID = "nexus-connections";

export function createConnectionsPage(): ControlUiView {
  return (container, initial) => {
    let context = initial;
    const props = () => {
      const lang = resolveLang(context.host.locale);
      return {
        title: tr(lang, "connections.title"),
        subtitle: tr(lang, "connections.subtitle"),
        copy: {
          myConnections: tr(lang, "connections.mine"),
          capabilities: tr(lang, "connections.capabilities"),
          companyCatalog: tr(lang, "connections.companyCatalog"),
          mail: tr(lang, "connections.mail"),
          mailDescription: tr(lang, "connections.mailDescription"),
          gmail: tr(lang, "connections.gmail"),
          gmailDescription: tr(lang, "connections.gmailDescription"),
          gmailAddAccount: tr(lang, "connections.gmailAddAccount"),
          gmailPermissionsDescription: tr(lang, "connections.gmailPermissionsDescription"),
          gmailReadPermissions: tr(lang, "connections.gmailReadPermissions"),
          gmailWritePermissions: tr(lang, "connections.gmailWritePermissions"),
          gmailAccessDraftsAction: tr(lang, "connections.gmailAccessDraftsAction"),
          gmailAccessLabelsAction: tr(lang, "connections.gmailAccessLabelsAction"),
          gmailSearchAction: tr(lang, "connections.gmailSearchAction"),
          gmailReadAction: tr(lang, "connections.gmailReadAction"),
          gmailDraftAction: tr(lang, "connections.gmailDraftAction"),
          gmailManageLabelsAction: tr(lang, "connections.gmailManageLabelsAction"),
          gmailMarkReadAction: tr(lang, "connections.gmailMarkReadAction"),
          gmailImportAction: tr(lang, "connections.gmailImportAction"),
          gmailSendAction: tr(lang, "connections.gmailSendAction"),
          gmailTrashAction: tr(lang, "connections.gmailTrashAction"),
          gmailPolicyAllow: tr(lang, "connections.gmailPolicyAllow"),
          gmailPolicyAsk: tr(lang, "connections.gmailPolicyAsk"),
          gmailPolicyDeny: tr(lang, "connections.gmailPolicyDeny"),
          gmailExecutionPolicy: tr(lang, "connections.gmailExecutionPolicy"),
          gmailGoogleAccess: tr(lang, "connections.gmailGoogleAccess"),
          gmailAuthorized: tr(lang, "connections.gmailAuthorized"),
          gmailNeedsAdditionalAccess: tr(lang, "connections.gmailNeedsAdditionalAccess"),
          gmailAddAccess: tr(lang, "connections.gmailAddAccess"),
          googleDrive: tr(lang, "connections.googleDrive"),
          googleDriveDescription: tr(lang, "connections.googleDriveDescription"),
          googleSheets: tr(lang, "connections.googleSheets"),
          googleSheetsDescription: tr(lang, "connections.googleSheetsDescription"),
          googleDocs: tr(lang, "connections.googleDocs"),
          googleDocsDescription: tr(lang, "connections.googleDocsDescription"),
          googleSingleAccount: tr(lang, "connections.googleSingleAccount"),
          googlePermissionsDescription: tr(lang, "connections.googlePermissionsDescription"),
          googleReadPermissions: tr(lang, "connections.googleReadPermissions"),
          googleWritePermissions: tr(lang, "connections.googleWritePermissions"),
          googleAccessFiles: tr(lang, "connections.googleAccessFiles"),
          googleViewSharing: tr(lang, "connections.googleViewSharing"),
          googleCreatePrivateFiles: tr(lang, "connections.googleCreatePrivateFiles"),
          googleCreateSharedFiles: tr(lang, "connections.googleCreateSharedFiles"),
          googleUpdatePrivateFiles: tr(lang, "connections.googleUpdatePrivateFiles"),
          googleUpdateSharedFiles: tr(lang, "connections.googleUpdateSharedFiles"),
          googleTrashFiles: tr(lang, "connections.googleTrashFiles"),
          googleManageSharing: tr(lang, "connections.googleManageSharing"),
          googleDeleteFiles: tr(lang, "connections.googleDeleteFiles"),
          googleAccessSpreadsheets: tr(lang, "connections.googleAccessSpreadsheets"),
          googleCreateSpreadsheets: tr(lang, "connections.googleCreateSpreadsheets"),
          googleUpdatePrivateSpreadsheetValues: tr(
            lang,
            "connections.googleUpdatePrivateSpreadsheetValues",
          ),
          googleUpdateSharedSpreadsheetValues: tr(
            lang,
            "connections.googleUpdateSharedSpreadsheetValues",
          ),
          googleEditPrivateSpreadsheets: tr(lang, "connections.googleEditPrivateSpreadsheets"),
          googleEditSharedSpreadsheets: tr(lang, "connections.googleEditSharedSpreadsheets"),
          googleClearSpreadsheetValues: tr(lang, "connections.googleClearSpreadsheetValues"),
          googleAccessDocuments: tr(lang, "connections.googleAccessDocuments"),
          googleCreateDocuments: tr(lang, "connections.googleCreateDocuments"),
          googleEditPrivateDocuments: tr(lang, "connections.googleEditPrivateDocuments"),
          googleEditSharedDocuments: tr(lang, "connections.googleEditSharedDocuments"),
          disconnectAll: tr(lang, "connections.disconnectAll"),
          slack: tr(lang, "connections.slack"),
          slackDescription: tr(lang, "connections.slackDescription"),
          slackBotIdentity: tr(lang, "connections.slackBotIdentity"),
          slackPersonalIdentity: tr(lang, "connections.slackPersonalIdentity"),
          github: tr(lang, "connections.github"),
          githubDescription: tr(lang, "connections.githubDescription"),
          fireflies: tr(lang, "connections.fireflies"),
          firefliesDescription: tr(lang, "connections.firefliesDescription"),
          whatsapp: tr(lang, "connections.whatsapp"),
          whatsappDescription: tr(lang, "connections.whatsappDescription"),
          telegram: tr(lang, "connections.telegram"),
          telegramDescription: tr(lang, "connections.telegramDescription"),
          moreChannels: tr(lang, "connections.moreChannels"),
          moreChannelsDescription: tr(lang, "connections.moreChannelsDescription"),
          connected: tr(lang, "connections.connected"),
          needsAttention: tr(lang, "connections.needsAttention"),
          notConnected: tr(lang, "connections.notConnected"),
          connect: tr(lang, "connections.connect"),
          add: tr(lang, "connections.add"),
          manage: tr(lang, "connections.manage"),
          view: tr(lang, "connections.view"),
          select: tr(lang, "connections.select"),
          multipleAccounts: tr(lang, "connections.multipleAccounts"),
          selectChannel: tr(lang, "connections.selectChannel"),
          lastSynced: tr(lang, "connections.lastSynced"),
          providedByAskPepio: tr(lang, "connections.providedByAskPepio"),
          disconnect: tr(lang, "connections.disconnect"),
          saveToSent: tr(lang, "connections.saveToSent"),
        },
        presented: context.presented,
      };
    };
    const mounted = initial.host.components.mountAppsConnections(container, props());
    return {
      update(next) {
        context = next;
        mounted.update(props());
      },
      dispose: () => mounted.dispose(),
    };
  };
}
