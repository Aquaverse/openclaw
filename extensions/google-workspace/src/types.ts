export const GOOGLE_IDENTITY_SCOPES = ["openid", "email", "profile"] as const;

export const GMAIL_PERMISSION_SCOPES = {
  read: ["https://www.googleapis.com/auth/gmail.readonly"],
  send: [
    "https://www.googleapis.com/auth/gmail.send",
    "https://www.googleapis.com/auth/gmail.compose",
  ],
  manage: ["https://www.googleapis.com/auth/gmail.modify"],
  import: ["https://www.googleapis.com/auth/gmail.insert"],
} as const;

export type GmailPermission = keyof typeof GMAIL_PERMISSION_SCOPES;

export const GMAIL_ACTIONS = [
  "accessDrafts",
  "accessLabels",
  "search",
  "read",
  "draft",
  "manageLabels",
  "markRead",
  "import",
  "send",
  "trash",
] as const;

export type GmailAction = (typeof GMAIL_ACTIONS)[number];
export type GmailActionDecision = "allow" | "ask" | "deny";

export const DEFAULT_GMAIL_ACTION_POLICIES: Record<GmailAction, GmailActionDecision> = {
  accessDrafts: "allow",
  accessLabels: "allow",
  search: "allow",
  read: "allow",
  draft: "allow",
  manageLabels: "allow",
  markRead: "allow",
  import: "allow",
  send: "ask",
  trash: "allow",
};

export type GmailCredential = {
  refreshFailed?: boolean;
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
  "accountId" | "refreshFailed" | "email" | "scopes" | "connectedAt" | "updatedAt"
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

export const GOOGLE_WORKSPACE_SERVICES = ["drive", "sheets", "docs"] as const;

export type GoogleWorkspaceService = (typeof GOOGLE_WORKSPACE_SERVICES)[number];

export const GOOGLE_WORKSPACE_SERVICE_SCOPES: Record<GoogleWorkspaceService, readonly string[]> = {
  drive: ["https://www.googleapis.com/auth/drive"],
  sheets: ["https://www.googleapis.com/auth/spreadsheets"],
  docs: ["https://www.googleapis.com/auth/documents"],
};

export const GOOGLE_WORKSPACE_ACTIONS = {
  drive: [
    "accessFiles",
    "viewSharing",
    "createPrivateFiles",
    "createSharedFiles",
    "updatePrivateFiles",
    "updateSharedFiles",
    "trashFiles",
    "manageSharing",
    "deleteFiles",
  ],
  sheets: [
    "accessSpreadsheets",
    "createSpreadsheets",
    "updatePrivateSpreadsheetValues",
    "updateSharedSpreadsheetValues",
    "editPrivateSpreadsheets",
    "editSharedSpreadsheets",
    "clearSpreadsheetValues",
  ],
  docs: ["accessDocuments", "createDocuments", "editPrivateDocuments", "editSharedDocuments"],
} as const satisfies Record<GoogleWorkspaceService, readonly string[]>;

export type GoogleWorkspaceAction =
  (typeof GOOGLE_WORKSPACE_ACTIONS)[GoogleWorkspaceService][number];

export type GoogleWorkspaceActionDecision = GmailActionDecision;

export const DEFAULT_GOOGLE_WORKSPACE_ACTION_POLICY: Record<
  GoogleWorkspaceService,
  Record<string, GoogleWorkspaceActionDecision>
> = {
  drive: {
    accessFiles: "allow",
    viewSharing: "allow",
    createPrivateFiles: "allow",
    createSharedFiles: "ask",
    updatePrivateFiles: "allow",
    updateSharedFiles: "ask",
    trashFiles: "allow",
    manageSharing: "ask",
    deleteFiles: "allow",
  },
  sheets: {
    accessSpreadsheets: "allow",
    createSpreadsheets: "allow",
    updatePrivateSpreadsheetValues: "allow",
    updateSharedSpreadsheetValues: "ask",
    editPrivateSpreadsheets: "allow",
    editSharedSpreadsheets: "ask",
    clearSpreadsheetValues: "allow",
  },
  docs: {
    accessDocuments: "allow",
    createDocuments: "allow",
    editPrivateDocuments: "allow",
    editSharedDocuments: "ask",
  },
};

export type GoogleWorkspaceCredential = {
  refreshFailed?: boolean;
  service: GoogleWorkspaceService;
  email: string;
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  scopes: string[];
  connectedAt: number;
  updatedAt: number;
};

export type GoogleWorkspaceConnectionView = Pick<
  GoogleWorkspaceCredential,
  "service" | "email" | "scopes" | "connectedAt" | "updatedAt"
> & {
  googleAuthorized: boolean;
  refreshFailed?: boolean;
  actionPolicies: Record<string, GoogleWorkspaceActionDecision>;
};

export type GoogleWorkspaceOAuthFlowView = {
  flowId: string;
  state: "pending" | "connected" | "failed" | "cancelled";
  connection?: GoogleWorkspaceConnectionView;
  error?: string;
};
