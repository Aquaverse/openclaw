export const OUTLOOK_SCOPES = {
  identity: ["openid", "profile", "email", "offline_access", "User.Read"],
  readWrite: ["Mail.ReadWrite"],
  send: ["Mail.Send"],
} as const;

export type OutlookPermission = "readWrite" | "send";

export const OUTLOOK_ACTIONS = [
  "accessMessages",
  "searchMessages",
  "deleteEmails",
  "markRead",
  "send",
] as const;

export type OutlookAction = (typeof OUTLOOK_ACTIONS)[number];
export type OutlookActionDecision = "allow" | "ask" | "deny";

export const DEFAULT_OUTLOOK_ACTION_POLICIES: Record<OutlookAction, OutlookActionDecision> = {
  accessMessages: "allow",
  searchMessages: "allow",
  deleteEmails: "allow",
  markRead: "allow",
  send: "ask",
};

export type OutlookCredential = {
  accountId: string;
  email: string;
  displayName?: string;
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  scopes: string[];
  connectedAt: number;
  updatedAt: number;
};

export type OutlookAccountView = Pick<
  OutlookCredential,
  "accountId" | "email" | "displayName" | "scopes" | "connectedAt" | "updatedAt"
> & {
  permissions: Record<OutlookPermission, boolean>;
  actionPolicies: Record<OutlookAction, OutlookActionDecision>;
};

export type OutlookOAuthFlowView = {
  flowId: string;
  state: "pending" | "connected" | "failed" | "cancelled";
  account?: OutlookAccountView;
  error?: string;
};
