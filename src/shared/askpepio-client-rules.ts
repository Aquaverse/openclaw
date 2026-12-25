import { z } from "zod";

const category = z.enum([
  "EMAIL",
  "PHONE",
  "ID",
  "CARD",
  "IP",
  "SECRET",
  "ACCOUNT",
  "PUBLIC_KEY",
  "PRIVATE_KEY",
]);

const ruleset = z.strictObject({
  schema_version: z.literal(1),
  policy_version: z.int().positive(),
  categories: z
    .array(category)
    .max(category.options.length)
    .refine((values) => new Set(values).size === values.length),
  keywords: z
    .array(
      z.strictObject({
        term: z
          .string()
          .min(1)
          .max(160)
          .refine(
            (term) =>
              !/\p{Surrogate}/u.test(term) &&
              Array.from(term).length <= 80 &&
              compact(fold(term)).length > 0,
          ),
        match: z.enum(["standard", "exact"]),
      }),
    )
    .max(200),
  identifiers: z
    .array(
      z.strictObject({
        prefix: z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,31}$/),
        digits: z.int().min(1).max(32),
      }),
    )
    .max(50),
});

export type ClientRuleset = z.infer<typeof ruleset>;

export function parseClientRuleset(raw: unknown): ClientRuleset | undefined {
  return ruleset.safeParse(raw).data;
}

const idNumber =
  /(?<![0-9A-Za-z_])[1-9]\d{5}(?:18|19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx](?![0-9A-Za-z_])/;

// Only compile built-in labels. Server-supplied terms and prefixes are literal strings.
function credentialField(label: RegExp): RegExp {
  const value =
    /["']?[ \t]*(?:[:：=]|(?:是(?!否|什么)|为)(?:[ \t]*[:：])?)[ \t]*(?!\{\s*(?:\}|"(?:type|description|title|format|anyOf|oneOf|\$ref)"\s*:))(?!["'“]?\[REDACTED:[A-Z_]+\])(?:"(?:\\.|[^"\\])+"|'(?:\\.|[^'\\])+'|“[^”]+”|[^\s,，;；。'"“]+)/;
  return new RegExp("(?<![a-zA-Z0-9_])(?:" + label.source + ")" + value.source, "i");
}

const account = credentialField(
  /登录账[户号]|账[户号]|帐号|用户名|登录名|user[ _-]?name|login[ _-]?(?:id|name)|account/,
);
const publicKey = credentialField(/公钥|public[ _-]?key/);
const privateKey = credentialField(/私钥|private[ _-]?key/);
const secrets = [
  credentialField(
    /密码|口令|password|passwd|pwd|密钥|api[ _-]?key|access[ _-]?key|client[ _-]?secret/,
  ),
  /(?<![\w-])eyJ[\w-]{8,}\.eyJ[\w-]{8,}\.[\w-]{8,}(?![\w-])/,
  /(?<![\w-])(?:sk|rk|pk)-[\w-]{16,}(?![\w-])/,
  /(?<!\w)(?:github_pat_\w{20,}|gh[pousr]_[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AIza[\w-]{30,}|(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}|npm_[A-Za-z0-9]{20,})(?!\w)/,
  /(?<![A-Z0-9])AKIA[A-Z0-9]{16}(?![A-Z0-9])/,
  /\bBearer[ \t]+[A-Za-z0-9._~+/=-]{12,}/i,
  /[?&#](?:token|access_token|auth_token|reset_token|sig|signature|x-amz-signature|x-amz-security-token|x-goog-signature)=[^&#\s<>"']+/i,
  /\b(?:otp|one[ -]?time[ -]?password|verification[ -]?code)['"]?[ \t]*[:=][ \t]*['"]?[A-Za-z0-9-]{3,16}/i,
  /\b(?:cvv|cvc)['"]?[ \t]*[:=][ \t]*['"]?\d{3,4}/i,
  /\bpin['"]?[ \t]*[:=][ \t]*['"]?\d{4,12}/i,
  /\b(?:recovery|backup)[ -]?code['"]?[ \t]*[:=][ \t]*['"]?[A-Za-z0-9-]{6,32}/i,
];

const detectors: Record<z.infer<typeof category>, (text: string) => boolean> = {
  // For a yes/no check the final valid character before @ suffices, even in long unbroken text.
  EMAIL: (text) => /(?<=[\p{L}\p{N}_.%+-])@[\p{L}\p{N}_.-]{1,253}\.[a-zA-Z]{2,}/u.test(text),
  PHONE: (text) =>
    /(?<!\d)(?:(?:\+?86|0086)[ \t.-]?)?1[3-9]\d[ \t.-]?\d{4}[ \t.-]?\d{4}(?!\d)/.test(text),
  ID: (text) => idNumber.test(text),
  CARD: (text) => {
    for (const [value] of text.matchAll(
      /(?<!\d)(?:\d{4}[ -]){3}\d{4}(?!\d)|(?<!\d)\d{16,19}(?![\dXx])/g,
    )) {
      if (!idNumber.test(value)) {
        return true;
      }
    }
    return false;
  },
  IP: (text) => {
    for (const [ip] of text.matchAll(
      /(?<![\d.])(?:10\.\d{1,3}|192\.168|172\.(?:1[6-9]|2\d|3[01]))(?:\.\d{1,3}){2}(?!\d|\.\d)/g,
    )) {
      if (ip.split(".").every((part) => Number(part) <= 255 && !/^0\d/.test(part))) {
        return true;
      }
    }
    return false;
  },
  SECRET: (text) => secrets.some((pattern) => pattern.test(text)),
  ACCOUNT: (text) => account.test(text),
  PUBLIC_KEY: (text) =>
    publicKey.test(text) ||
    /-----BEGIN(?: [A-Z0-9]+)* PUBLIC KEY-----/.test(text) ||
    /(?<![\w-])(?:ssh-(?:rsa|ed25519|dss)|ecdsa-sha2-\S+)[ \t]+[A-Za-z0-9+/]{16,}={0,2}/.test(text),
  PRIVATE_KEY: (text) =>
    privateKey.test(text) || /-----BEGIN(?: [A-Z0-9]+)* PRIVATE KEY-----/.test(text),
};

function fold(text: string): string {
  return text.normalize("NFKC").toLowerCase().replaceAll("ß", "ss").replaceAll("ς", "σ");
}

function compact(text: string): string {
  return text.replace(/[ \t\u200b\ufeff]/g, "");
}

// Keep spaces as word boundaries for short codes, including when the code itself is spaced out.
function matchesShortCode(text: string, code: string): boolean {
  const first = code.charAt(0);
  for (let i = text.indexOf(first); i !== -1; i = text.indexOf(first, i + 1)) {
    if (/[a-z0-9]/.test(text.charAt(i - 1))) {
      continue;
    }
    let end = i + 1;
    let j = 1;
    while (j < code.length) {
      while (/[ \t\u200b\ufeff]/.test(text.charAt(end))) {
        end++;
      }
      if (text.charAt(end) !== code.charAt(j)) {
        break;
      }
      end++;
      j++;
    }
    if (j === code.length && !/[a-z0-9]/.test(text.charAt(end))) {
      return true;
    }
  }
  return false;
}

function matchesIdentifier(text: string, prefix: string, digits: number): boolean {
  for (let i = text.indexOf(prefix); i !== -1; i = text.indexOf(prefix, i + 1)) {
    const start = i + prefix.length;
    const end = start + digits;
    if (
      end <= text.length &&
      !/\d/.test(text.charAt(end)) &&
      /^\d+$/.test(text.slice(start, end))
    ) {
      return true;
    }
  }
  return false;
}

export function createClientBlockMatcher(rules: ClientRuleset) {
  const exact: string[] = [];
  const short: string[] = [];
  const standard: string[] = [];
  for (const { match, term } of rules.keywords) {
    if (match === "exact") {
      exact.push(term);
    } else {
      const key = compact(fold(term));
      (/^[a-z0-9]{1,3}$/.test(key) ? short : standard).push(key);
    }
  }
  function matchesTerm(text: string): boolean {
    if (
      rules.identifiers.some(({ prefix, digits }) => matchesIdentifier(text, prefix, digits)) ||
      exact.some((term) => text.includes(term))
    ) {
      return true;
    }
    if (!short.length && !standard.length) {
      return false;
    }
    const folded = fold(text);
    if (short.some((key) => matchesShortCode(folded, key))) {
      return true;
    }
    const compacted = compact(folded);
    return standard.some((key) => compacted.includes(key));
  }
  return (text: string) => {
    const categories: Array<ClientRuleset["categories"][number] | "TERM"> = rules.categories.filter(
      (name) => detectors[name](text),
    );
    if (matchesTerm(text)) {
      categories.push("TERM");
    }
    return categories;
  };
}

export function matchesClientBlock(rules: ClientRuleset, text: string): boolean {
  return createClientBlockMatcher(rules)(text).length > 0;
}
