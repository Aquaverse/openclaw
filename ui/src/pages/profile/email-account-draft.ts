import { asOptionalRecord } from "@openclaw/normalization-core/record-coerce";

export type Draft = {
  id?: string;
  email: string;
  password: string;
  savedPassword?: unknown;
  user: string;
  from: string;
  imapHost: string;
  imapPort: string;
  smtpHost: string;
  smtpPort: string;
  smtpSecurity: "starttls" | "tls";
  saveSentCopy: boolean;
  sentMailbox: string;
};

const SAVED_PASSWORD_MASK = "••••••••••••";

export const emptyDraft = (): Draft => ({
  email: "",
  password: "",
  user: "",
  from: "",
  imapHost: "",
  imapPort: "993",
  smtpHost: "",
  smtpPort: "587",
  smtpSecurity: "starttls",
  saveSentCopy: true,
  sentMailbox: "",
});

export function draftFromAccount(id: string, value: unknown): Draft {
  const account = asOptionalRecord(value);
  const smtp = asOptionalRecord(account?.smtp);
  const user = typeof account?.user === "string" ? account.user : "";
  const from = typeof account?.from === "string" ? account.from.trim() : "";
  const email = typeof account?.email === "string" ? account.email.trim() : "";
  const address = email || from || (user.includes("@") ? user.trim() : "");
  return {
    id,
    email: address,
    password: account?.password === undefined ? "" : SAVED_PASSWORD_MASK,
    ...(account?.password === undefined ? {} : { savedPassword: account.password }),
    user,
    from: from || address,
    imapHost: typeof account?.host === "string" ? account.host : "",
    imapPort: typeof account?.port === "number" ? String(account.port) : "993",
    smtpHost: typeof smtp?.host === "string" ? smtp.host : "",
    smtpPort: typeof smtp?.port === "number" ? String(smtp.port) : "587",
    smtpSecurity: smtp?.security === "tls" ? "tls" : "starttls",
    saveSentCopy: account?.saveSentCopy !== false,
    sentMailbox: typeof account?.sentMailbox === "string" ? account.sentMailbox : "",
  };
}

export function mailErrorHint(message: string, protocol: "SMTP" | "IMAP") {
  if (protocol === "SMTP") {
    if (/Greeting never received|GREETING_TIMEOUT/i.test(message)) {
      return "smtpGreetingTimeout";
    }
    if (
      /WRONG_VERSION_NUMBER|wrong version number|unknown protocol|STARTTLS.*not supported/i.test(
        message,
      )
    ) {
      return "smtpModeError";
    }
  }
  if (/ENOTFOUND|EAI_AGAIN|EDNS/i.test(message)) {
    return "dnsError";
  }
  if (/ECONNREFUSED/i.test(message)) {
    return "refusedError";
  }
  if (
    /ETLS|ERR_SSL|ERR_TLS|SSL handshake|TLS handshake|SELF_SIGNED|self.signed|UNABLE_TO_VERIFY|UNABLE_TO_GET_ISSUER|CERT_HAS_EXPIRED|CERT_ALTNAME/i.test(
      message,
    )
  ) {
    return "tlsError";
  }
  if (/ETIMEDOUT|timeout|timed out/i.test(message)) {
    return "timeoutError";
  }
  if (
    /AUTHENTICATIONFAILED|AUTHORIZATIONFAILED|Invalid credentials|Invalid login|Invalid password|bad credentials|username and password not accepted|App(?:lication)?[ -]specific password|EAUTH|Invalid username or password|authentication failed|authenticate failed|login failed|\b53[45]\b|\b5\.7\.9\b/i.test(
      message,
    )
  ) {
    return "authError";
  }
  if (
    /ESOCKET|ECONNECTION|connection closed|socket hang up|ECONNRESET|ENETUNREACH|EHOSTUNREACH|EPIPE|EPROXY|ProxyError|EConnectionClosed|ENETDOWN/i.test(
      message,
    )
  ) {
    return "mailNetworkError";
  }
  return "connectionUnknown";
}
