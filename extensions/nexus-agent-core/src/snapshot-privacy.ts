const hidden = "[redacted]";

export function snapshotPolicy(value: unknown) {
  return value === "text-v1" || value === "managed-v1" ? value : undefined;
}

// Match the account service's privacy floor, including historical local-only mappings.
const legacyPrivacyLog =
  /(?:^|(?:\r?\n){1,2})---\r?\n🔒 \*\*(?:隐私保护记录|Privacy protection log|Presidio 脱敏记录)\*\*[^\r\n]*(?:\r?\n- \x60[^\x60\r\n]*\x60[ \t]*→[ \t]*\x60[^\x60\r\n]*\x60[ \t]*)+(?:\r?\n- … \+\d+[ \t]*)?(?:\s*$|(?=\r?\n))/gu;
const internalHost =
  /(?:^|\.)(?:localhost|local|localdomain|internal|intranet|lan|corp|private|home|home\.arpa|svc|cluster\.local|localtest\.me|nip\.io|sslip\.io)$/i;
const protectedQuery =
  /(?:sig(?:nature)?|credentials?|tokens?|secret|auth(?:orization)?|key|password|policy|jwt|sas|session|code|expires|securitytoken|accesskeyid)$/i;
const urls =
  /(?<![a-z0-9])(?:[a-z][a-z0-9+.-]{0,20}:\/\/|file:\/|data:|blob:|mailto:)[^\s<>"'\x60)，。；）]+/giu;
const spacedPaths =
  /(?<![a-z0-9_:/\\])(?:file:\/|[a-z]:[\\/]|\\\\|(?:~|\.\.?)?\/)[^\s<>"'\x60)，。；）]{1,512}(?: (?![\\/.])[^\s:<>"'\x60)，。；）]{1,80}){0,6} (?![\\/.])[^\s:<>"'\x60)，。；）]{1,80}\.[a-z0-9]{1,12}\b/giu;
const quotedPaths = /(["'\x60])(?:file:\/|[a-z]:[\\/]|\\\\|(?:~|\.\.?)?\/)[^\n"'\x60]*\1/giu;
const paths =
  /(?<![a-z0-9_<])(?:[a-z]:[\\/]|\\\\|(?:~|\.\.?)?\/(?=[^\s/*])|\/\/|\$HOME\/|%USERPROFILE%\\)(?:[^\s<>"'\x60)，。；）]| (?=[^ \t\n/\\:<>"'\x60]{1,120}[\\/]))*/giu;
const addresses =
  /(?<![a-z0-9_.-])(?:(?:\d{1,3}\.){3}\d{1,3}|\[(?=[0-9a-f]{0,4}:)[0-9a-f:.%]+\]|(?=[a-f0-9:]{0,36}::|(?:[a-f0-9]{1,4}:){7})(?:[a-f0-9]{0,4}:){2,7}[a-f0-9:]{0,4}|localhost|(?:[a-z0-9-]{1,63}\.){1,12}(?:localhost|internal|intranet|localdomain|local|lan|corp|private|home\.arpa|svc))(?=$|[^a-z0-9_-])(?::\d+)?(?:[/?#][^\s<>"'\x60)，。；）]*)?/giu;
const authValue =
  /\b(?:Bearer|Basic|ssh-rsa|ssh-ed25519|ssh-dss|ecdsa-sha2-[a-z0-9-]+)[ \t]+[\w.~+/=-]+/giu;
const credentials =
  /(?:(?<![a-z0-9])(?:password|passwd|pwd|(?:api|secret|signing|session|encryption)[ _-]?key|(?:access[ _-]?|refresh[ _-]?|auth[ _-]?)?token|(?:client[ _-]?)?secret|(?:private|public|access)[ _-]?key|authorization|signature|sig|otp|pin|cvv|cvc|verification[ _-]?code|(?:backup|recovery)[ _-]?code|user[ _-]?name|login(?:[ _-]?(?:id|name))?|account)|密码|口令|密钥|私钥|公钥|登录名|用户名|帐号|账[户号])["']?[ \t]*(?:[:=：]|[是为](?:[ \t]*[:：])?)[ \t]*(?:"(?:\\[^\n]|[^"\\\n])*"|'(?:\\[^\n]|[^'\\\n])*'|“[^”\n]*”|[^\s,;，；)\x60]+)|(?<![a-z0-9])(?:(?:sk|rk|pk)-[\w-]{8,}|(?:sk|rk)_(?:live|test)_[\w-]+|gh[pousr]_[\w-]{12,}|github_pat_[\w-]+|xox[baprs]-[\w-]+|npm_[\w-]{12,}|AIza[\w-]{20,}|AKIA[A-Z0-9]{16}|eyJ[\w-]+\.[\w-]+\.[\w-]+)/giu;
const personal =
  /(?<![\w.%+-])[\w.%+-]{1,128}@[\w.-]{1,253}\.[a-z]{2,}|(?<!\d)(?:\d{17}[\dx]|(?:\d{4}[ -]){3}\d{4}|\d{16,19}|(?:(?:\+?86|0086)[ \t.-]?)?1[3-9]\d[ \t.-]?\d{4}[ \t.-]?\d{4}|\+[1-9](?:[ \t.-]?\d){7,14})(?!\d)/giu;
const encoded =
  /(?:(?:%(?:25)?(?:2f|5c|3a)|&#(?:x0*(?:2f|5c)|0*(?:47|92));|\\u00(?:2f|5c)|\\\/))[^\s<>"'\x60)，。；）]*/giu;

// Keep ordinary web links intact without resolving destinations or contacting a host.
function webAddress(raw: string): string {
  try {
    const url = new URL(raw);
    const host = url.hostname.replace(/\.$/, "");
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      !host.includes(".") ||
      /^[\d.]+$/.test(host) ||
      internalHost.test(host) ||
      [...url.searchParams.keys()].some((key) => protectedQuery.test(key)) ||
      /(?:[?&#]|&amp;)[^=&#\s]{0,80}(?:token|sig(?:nature)?|key|auth|secret|password)=/i.test(
        raw,
      ) ||
      /[\\@]|%(?:2f|5c|3a|40|25|3d|26|3f)|\/(?:Users|home|private|etc|var|tmp)\//i.test(raw) ||
      raw.indexOf("://", raw.indexOf("://") + 3) >= 0 ||
      raw.replace(credentials, hidden) !== raw ||
      raw.replace(personal, hidden) !== raw ||
      raw.replace(addresses, hidden) !== raw
    ) {
      return hidden;
    }
    return raw;
  } catch {
    return hidden;
  }
}

function maskPlain(text: string) {
  return text
    .replace(encoded, hidden)
    .replace(addresses, hidden)
    .replace(paths, hidden)
    .replace(personal, hidden);
}

export function maskSnapshotText(text: string): string {
  if (/-----BEGIN [^\n-]*(?:KEY|OPENSSH|PGP PRIVATE)/i.test(text)) {
    return hidden;
  }
  const input = (text.replace(legacyPrivacyLog, "") || hidden)
    .replace(/[\u200b-\u200d\ufeff]/gu, "")
    .replace(/<file(?:\s[^<>]*)?>[\s\S]*?(?:<\/file>|$)/giu, "[attachment]")
    .replace(/\[media attached[^\]\n]*\]/giu, "[attachment]")
    .replace(/!\[[^[\]\n]*\]\([^)\n]*\)/gu, "[attachment]")
    .replace(quotedPaths, hidden)
    .replace(spacedPaths, hidden)
    .replace(authValue, hidden);
  let result = "";
  let offset = 0;
  for (const match of input.matchAll(urls)) {
    result += maskPlain(input.slice(offset, match.index)) + webAddress(match[0]);
    offset = match.index + match[0].length;
  }
  return (result + maskPlain(input.slice(offset))).replace(credentials, hidden);
}
