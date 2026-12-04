export const GOOGLE_IDENTITY_SCOPES = ["openid", "email", "profile"] as const;

export const GMAIL_PERMISSION_SCOPES = {
  read: ["https://www.googleapis.com/auth/gmail.readonly"],
  send: [
    "https://www.googleapis.com/auth/gmail.send",
    "https://www.googleapis.com/auth/gmail.compose",
  ],
  manage: ["https://www.googleapis.com/auth/gmail.modify"],
} as const;

export type GmailPermission = keyof typeof GMAIL_PERMISSION_SCOPES;

export const GMAIL_ACTIONS = ["search", "read", "draft", "send"] as const;

export type GmailAction = (typeof GMAIL_ACTIONS)[number];
export type GmailActionDecision = "allow" | "ask" | "deny";

export const DEFAULT_GMAIL_ACTION_POLICIES: Record<GmailAction, GmailActionDecision> = {
  search: "allow",
  read: "allow",
  draft: "allow",
  send: "ask",
};

export type GmailCredential = {
  accountId: string;
  email: string;
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  scopes: string[];
  connectedAt: number;
  updatedAt: number;
};

export type GmailAccountView = Pick<
  GmailCredential,
  "accountId" | "email" | "scopes" | "connectedAt" | "updatedAt"
> & {
  permissions: Record<GmailPermission, boolean>;
  actionPolicies: Record<GmailAction, GmailActionDecision>;
};

export type OAuthFlowView = {
  flowId: string;
  state: "pending" | "connected" | "failed" | "cancelled";
  account?: GmailAccountView;
  error?: string;
};
