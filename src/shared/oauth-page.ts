import { escapeHtml } from "./html-escape.js";

// Inline ui/public/askpepio/favicon.svg so callbacks need no external assets.
const LOGO_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" aria-hidden="true">
  <defs><linearGradient id="bg" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="512" y2="512"><stop offset="0" stop-color="#FF7A45"/><stop offset="1" stop-color="#F2385A"/></linearGradient></defs>
  <rect width="512" height="512" rx="112" fill="url(#bg)"/>
  <g transform="translate(256 258) scale(1.18) translate(-288 -254)">
    <circle cx="288.0" cy="232.0" r="92.0" fill="none" stroke="#FFFFFF" stroke-width="60.0"/>
    <path d="M166 232 H226 V328 Q226 334 221.8 338.2 L174.5 385.5 Q166 394 166 382 Z" fill="#FFFFFF"/>
  </g>
</svg>`;

// Callback transports admit exactly these bytes through their stylesheet CSP hash.
export const OAUTH_PAGE_STYLES = `
    :root {
      color-scheme: light dark;
      --text: #191b20;
      --text-dim: #60646d;
      --page-bg: #f5f6f8;
      --surface: #ffffff;
      --detail-bg: #f1f2f5;
      --shadow: 0 16px 52px rgb(24 30 42 / 0.07);
      font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      font-synthesis: none;
      -webkit-font-smoothing: antialiased;
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --text: #f2f3f5;
        --text-dim: #a9afb9;
        --page-bg: #0f1012;
        --surface: #181a1e;
        --detail-bg: #22252a;
        --shadow: 0 16px 52px rgb(0 0 0 / 0.18);
      }
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      min-height: 100svh;
      display: grid;
      place-items: center;
      padding: 24px;
      background: var(--page-bg);
      color: var(--text);
      text-align: center;
    }
    main {
      width: min(100%, 480px);
      padding: clamp(28px, 6vw, 44px) clamp(24px, 5vw, 40px);
      border-radius: 24px;
      background: var(--surface);
      box-shadow: var(--shadow);
      overflow-wrap: anywhere;
    }
    .logo {
      width: 56px;
      height: 56px;
      margin: 0 auto 24px;
    }
    .logo svg { display: block; width: 100%; height: 100%; }
    h1 {
      margin: 0 0 12px;
      font-size: clamp(23px, 5vw, 28px);
      line-height: 1.2;
      font-weight: 650;
      letter-spacing: -0.035em;
      text-wrap: balance;
    }
    p {
      margin: 0;
      color: var(--text-dim);
      font-size: 15px;
      line-height: 1.65;
    }
    .details {
      margin-top: 24px;
      padding: 14px 16px;
      border-radius: 12px;
      background: var(--detail-bg);
      color: var(--text-dim);
      font: 13px/1.6 ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      text-align: left;
      white-space: pre-wrap;
    }
`;

type Copy = { en: string; zh: string };
export type OAuthPage = { heading: Copy; message: Copy };

export function renderLocalizedOAuthPage(language: string | undefined, page: OAuthPage): string {
  let locale: keyof Copy = "en";
  let best = 0;
  for (const range of language?.split(",") ?? []) {
    const [tag = "", weight] = range
      .trim()
      .toLowerCase()
      .split(/\s*;\s*q=/);
    const base = tag.split("-")[0];
    const q = weight === undefined ? 1 : Number(weight);
    if ((base === "zh" || base === "en") && q > best && q <= 1) {
      locale = base;
      best = q;
    }
  }
  return renderOAuthPage({
    lang: locale === "zh" ? "zh-CN" : "en",
    title: page.heading[locale],
    heading: page.heading[locale],
    message: page.message[locale],
  });
}

export function renderOAuthPage(options: {
  lang?: "zh-CN" | "en";
  title: string;
  heading: string;
  message: string;
  details?: string;
}): string {
  const title = escapeHtml(options.title);
  const heading = escapeHtml(options.heading);
  const message = escapeHtml(options.message);
  const details = options.details ? escapeHtml(options.details) : undefined;

  return `<!doctype html>
<html lang="${options.lang ?? "en"}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="color-scheme" content="light dark" />
  <title>AskPepio · ${title}</title>
  <style>${OAUTH_PAGE_STYLES}</style>
</head>
<body>
  <main>
    <div class="logo">${LOGO_SVG}</div>
    <h1>${heading}</h1>
    <p>${message}</p>
    ${details ? `<div class="details">${details}</div>` : ""}
  </main>
</body>
</html>`;
}

/** Renders the local OAuth callback success page after provider authentication completes. */
export function oauthSuccessHtml(message: string): string {
  return renderOAuthPage({
    title: "Authentication successful",
    heading: "Authentication successful",
    message,
  });
}

/** Renders the local OAuth callback error page without exposing raw credential material. */
export function oauthErrorHtml(message: string, details?: string): string {
  return renderOAuthPage({
    title: "Authentication failed",
    heading: "Authentication failed",
    message,
    details,
  });
}
