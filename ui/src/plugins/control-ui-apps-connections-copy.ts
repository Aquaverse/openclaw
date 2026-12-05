import {
  emptyGmailConnectionsCopy,
  type GmailConnectionsCopy,
} from "./control-ui-gmail-connections.tsx";
import {
  emptyGoogleWorkspaceConnectionsCopy,
  type GoogleWorkspaceConnectionsCopy,
} from "./control-ui-google-workspace-connections.tsx";
import {
  emptyOutlookMailConnectionsCopy,
  type OutlookMailConnectionsCopy,
} from "./control-ui-outlook-mail-connections.tsx";

export type AppsConnectionsCopy = GmailConnectionsCopy &
  GoogleWorkspaceConnectionsCopy &
  OutlookMailConnectionsCopy & {
    myConnections: string;
    capabilities: string;
    companyCatalog: string;
    mail: string;
    mailDescription: string;
    slack: string;
    slackDescription: string;
    slackBotIdentity: string;
    slackPersonalIdentity: string;
    github: string;
    githubDescription: string;
    fireflies: string;
    firefliesDescription: string;
    whatsapp: string;
    whatsappDescription: string;
    telegram: string;
    telegramDescription: string;
    moreChannels: string;
    moreChannelsDescription: string;
    connected: string;
    needsAttention: string;
    notConnected: string;
    connect: string;
    add: string;
    manage: string;
    view: string;
    select: string;
    multipleAccounts: string;
    selectChannel: string;
    lastSynced: string;
    providedByAskPepio: string;
    disconnect: string;
    saveToSent: string;
  };

export const emptyAppsConnectionsCopy: AppsConnectionsCopy = {
  myConnections: "",
  capabilities: "",
  companyCatalog: "",
  mail: "",
  mailDescription: "",
  ...emptyGmailConnectionsCopy,
  ...emptyGoogleWorkspaceConnectionsCopy,
  ...emptyOutlookMailConnectionsCopy,
  slack: "",
  slackDescription: "",
  slackBotIdentity: "",
  slackPersonalIdentity: "",
  github: "",
  githubDescription: "",
  fireflies: "",
  firefliesDescription: "",
  whatsapp: "",
  whatsappDescription: "",
  telegram: "",
  telegramDescription: "",
  moreChannels: "",
  moreChannelsDescription: "",
  connected: "",
  needsAttention: "",
  notConnected: "",
  connect: "",
  add: "",
  manage: "",
  view: "",
  select: "",
  multipleAccounts: "",
  selectChannel: "",
  lastSynced: "",
  providedByAskPepio: "",
  disconnect: "",
  saveToSent: "",
};
