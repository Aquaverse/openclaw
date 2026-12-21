import { createHash } from "node:crypto";
import type { ServerResponse } from "node:http";
import { isRecord } from "@openclaw/normalization-core/record-coerce";
import { browserAccountCopy, type AccountLanguage } from "./browser-account-copy.js";
import { invisibleCodeCharacters } from "./enterprise-login.js";

export const loginPath = "/__askpepio/login";

export function escape(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

// Keep Gateway URL fragments in the browser through both form submissions.

const preserveFragment = `if(location.hash&&document.forms[0]){document.forms[0].action+=location.hash}
const code=document.querySelector('input[name="code"]');
code?.addEventListener("input",()=>{
  const cleaned=code.value.replace(${invisibleCodeCharacters},"");
  if(cleaned!==code.value) code.value=cleaned;
});`;
// On development startup the account gate hands the same port to the selected Gateway.
export const waitForGateway = `const workspace = document.querySelector('[data-workspace]');
async function ready() {
  try {
    const response = await fetch('/startupz', { cache: 'no-store' });
    if (response.ok && (await response.json()).status === 'started') {
      location.replace(workspace.dataset.workspace);
      return;
    }
    document.querySelector('[data-login-recovery]').hidden =
      response.headers.get('X-AskPepio-Login') !== 'required';
  } catch {}
  setTimeout(ready, 1000);
}
ready();`;

export const waitForLogin =
  "async function ready(){try{const r=await fetch('/__askpepio/login',{cache:'no-store'});if(r.headers.get('X-AskPepio-Login')==='ready'){location.replace('/__askpepio/login');return}}catch{}setTimeout(ready,1000)}ready()";

export function loginPage(
  lang: AccountLanguage,
  res: ServerResponse,
  status: number,
  content: string,
  script = preserveFragment,
  title = browserAccountCopy[lang].loginTitle,
) {
  res.writeHead(status, {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Security-Policy": `default-src 'none'; script-src 'sha256-${createHash("sha256").update(script).digest("base64")}'; connect-src 'self'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'`,
    "Content-Language": lang,
    "Referrer-Policy": "same-origin",
  });
  res.end(`<!doctype html><html lang="${lang}"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<style>body{font:16px system-ui,sans-serif;background:#f6f5f2;color:#292520;margin:0}main{max-width:24rem;margin:12vh auto;padding:2rem;background:white;border:1px solid #ddd;border-radius:16px}h1{font-size:1.5rem}label,input,button{display:block}input,button{font:inherit;box-sizing:border-box;width:100%;margin-top:.6rem;padding:.7rem}button{cursor:pointer}p[role=alert]{color:#a32e27}</style>
<main><h1>${title}</h1>${content}<script>${script}</script></main></html>`);
}

export function organizationControl(lang: AccountLanguage, organizations: unknown) {
  if (!Array.isArray(organizations) || !organizations.length) {
    return "";
  }
  const copy = browserAccountCopy[lang];
  if (organizations.length === 1) {
    const org: unknown = organizations[0];
    if (!isRecord(org) || typeof org.name !== "string") {
      throw new Error("Invalid organization");
    }
    const id = typeof org.org_id === "string" ? org.org_id : "";
    return `<p style="overflow-wrap:anywhere">${copy.organization} · <strong title="${escape(id)}">${escape(org.name)}</strong></p>`;
  }
  const options = organizations.map((org: unknown) => {
    if (
      !isRecord(org) ||
      typeof org.ticket !== "string" ||
      !org.ticket ||
      typeof org.name !== "string"
    ) {
      throw new Error("Invalid organization choice");
    }
    return `<option value="${escape(org.ticket)}">${escape(org.name)}</option>`;
  });
  return `<label>${copy.organization}<select name="organization_ticket" required style="width:100%;font:inherit;padding:10px;margin: .6rem 0 1rem">
    <option value="" disabled selected>${copy.chooseOrganization}</option>${options.join("")}</select></label>`;
}

export function form(
  lang: AccountLanguage,
  res: ServerResponse,
  next: string,
  challenge = "",
  error = "",
  status = 200,
  dev = false,
  organizations?: unknown,
  retryTicket?: string | null,
) {
  const copy = browserAccountCopy[lang];
  loginPage(
    lang,
    res,
    status,
    `<p>${challenge ? copy.sent : dev ? copy.devIntro : copy.ownerIntro}${challenge && Array.isArray(organizations) && organizations.length > 1 ? " " + copy.chooseBeforeLogin : ""}</p>${error ? '<p role="alert">' + escape(error) + "</p>" : ""}
<form method="post" action="${loginPath}?lang=${lang}"><input type="hidden" name="next" value="${escape(next)}">
${challenge ? organizationControl(lang, organizations) : ""}
${challenge && retryTicket ? `<input type="hidden" name="organization_ticket" value="${escape(retryTicket)}">` : ""}
${challenge ? '<input type="hidden" name="challenge" value="' + escape(challenge) + '"><label>' + copy.otp + '<input name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" required autofocus></label>' : "<label>" + copy.email + '<input type="email" name="email" autocomplete="email" required autofocus></label>'}
<button>${challenge ? copy.submit : copy.send}</button></form>${challenge ? '<p><a href="' + escape(next) + '">' + copy.resend + "</a></p>" : ""}`,
  );
}
