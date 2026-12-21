// Scoped under .nexus-page so nothing leaks into the host. The rules below are the pages not yet moved to the new skeleton:
// they follow the host theme through currentColor, and only their status accents are fixed. The tokens, the shell (rail,
// content, components) and the Work page come from the sibling files; the shell comes after these rules so it wins ties.
import { NEXUS_EA_CSS } from "./style-ea.ts";
import { NEXUS_FILES_CSS } from "./style-files.ts";
import { NEXUS_GOALS_CSS } from "./style-goals.ts";
import { NEXUS_PEOPLE_CSS } from "./style-people.ts";
import { NEXUS_SHELL_CSS } from "./style-shell.ts";
import { NEXUS_TOKENS_CSS } from "./style-tokens.ts";
import { NEXUS_WORK_CSS } from "./style-work.ts";

const LEGACY_CSS = `
.nexus-page [hidden]{display:none !important}
.nexus-page h1{font-size:20px;margin:12px 0}
.nexus-page h2{font-size:15px;margin:20px 0 6px;opacity:.7}
.nexus-page table{border-collapse:collapse;width:100%}
.nexus-page th,.nexus-page td{text-align:left;border-bottom:1px solid color-mix(in srgb,currentColor 14%,transparent);padding:6px 8px;vertical-align:top}
.nexus-page th{opacity:.65;font-weight:500}
.nexus-page code,.nexus-page pre{font:12px/1.4 ui-monospace,monospace}
.nexus-page pre{margin:0;white-space:pre-wrap;word-break:break-word}
.nexus-page a{color:var(--nx-accent)}
.nexus-page .muted{opacity:.65}
.nexus-page .pill{border:1px solid color-mix(in srgb,currentColor 25%,transparent);border-radius:10px;padding:0 8px}
.nexus-page .pending{color:var(--nx-amber)}.nexus-page .bad{color:var(--nx-rose)}.nexus-page .ok{color:var(--nx-green)}
.nexus-page .hint{border:1px solid color-mix(in srgb,currentColor 18%,transparent);border-radius:6px;padding:8px 12px;margin:8px 0}
.nexus-page .error{color:var(--nx-rose);margin:12px 0}
.nexus-page .nx-notice{margin:8px 0;padding:6px 12px;border:1px solid color-mix(in srgb,currentColor 18%,transparent);border-radius:6px}
.nexus-page .nx-notice.ok{color:var(--nx-green)}
.nexus-page .nx-btn{font:inherit;color:inherit;background:none;border:1px solid color-mix(in srgb,currentColor 28%,transparent);border-radius:6px;padding:1px 10px;cursor:pointer}
.nexus-page .nx-btn:disabled{opacity:.45;cursor:not-allowed}
.nexus-page .nx-btn.nx-disabled{opacity:.55;cursor:not-allowed}
.nexus-page .nx-primary{background:var(--nx-accent);border-color:var(--nx-accent);color:var(--accent-foreground,#fff)}
.nexus-page .nx-danger{border-color:var(--nx-rose);color:var(--nx-rose)}
.nexus-page .hint .nx-btn{margin-left:8px}
.nexus-page .nx-overlay{position:fixed;inset:0;background:rgba(0,0,0,.45);display:flex;align-items:center;justify-content:center;z-index:1000;padding:16px}
.nexus-page .nx-dialog{background:Canvas;color:CanvasText;border:1px solid color-mix(in srgb,currentColor 22%,transparent);border-radius:10px;max-width:560px;width:100%;max-height:90vh;overflow:auto;padding:16px 20px;box-shadow:0 12px 40px rgba(0,0,0,.35)}
.nexus-page .nx-dialog:has(.nx-work-input){box-sizing:border-box;min-width:0;max-height:min(90vh,calc(100dvh - 32px));overflow-wrap:anywhere}
.nexus-page .nx-work-input .nx-row{display:flex;flex-direction:column;align-items:stretch;gap:10px;margin:14px 0}
.nexus-page .nx-work-input .nx-label{flex:none;white-space:pre-wrap;line-height:1.6;opacity:.9;max-height:24vh;overflow:auto;padding:2px 6px 2px 0}
.nexus-page .nx-dialog .nx-work-input textarea{flex:none;resize:vertical;margin:0;padding:12px 14px;min-height:112px;max-height:40vh;line-height:1.5}
.nexus-page .nx-work-input .muted{margin:10px 0;line-height:1.5}
.nexus-page .nx-dialog.nx-dialog-wide{max-width:min(860px,96vw)}
.nexus-page .nx-dialog-wide .nx-label{flex:0 0 132px}
.nexus-page .nx-dialog-wide .nx-row{margin:10px 0;gap:14px}
.nexus-page .nx-dialog-wide .nx-row input[type=checkbox]{flex:0 0 auto;width:auto;margin:3px 0 0}
.nexus-page .nx-dialog-wide .nx-li{display:block;padding:14px 16px;margin:12px 0;border:1px solid color-mix(in srgb,currentColor 18%,transparent);border-radius:10px}
.nexus-page .nx-dialog-wide .nx-li > .nx-btn{margin:8px 8px 0 0}
.nexus-page .nx-dialog-wide .muted{margin:4px 0 10px;line-height:1.5}
.nexus-page .nx-title{font-size:16px;margin:0 0 8px;opacity:1}
.nexus-page .nx-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;position:sticky;top:-16px;z-index:2;background:Canvas;margin:-16px -20px 0;padding:16px 20px 8px}
.nexus-page .nx-head .nx-title{margin:0;min-width:0;word-break:break-word}
.nexus-page .nx-x{flex:0 0 auto;font:inherit;font-size:22px;line-height:1;color:inherit;background:none;border:none;border-radius:6px;padding:0 6px;cursor:pointer;opacity:.7}
.nexus-page .nx-x:hover{opacity:1}
.nexus-page .nx-x:disabled{opacity:.35;cursor:not-allowed}
.nexus-page .nx-row{display:flex;gap:12px;align-items:flex-start;margin:6px 0}
.nexus-page .nx-label{flex:0 0 88px;opacity:.65}
.nexus-page .nx-value{flex:1;min-width:0;word-break:break-word}
.nexus-page .nx-row input,.nexus-page .nx-row textarea,.nexus-page .nx-row select{flex:1;min-width:0;font:inherit;color:inherit;background:transparent;border:1px solid color-mix(in srgb,currentColor 28%,transparent);border-radius:6px;padding:4px 8px}
.nexus-page .nx-row textarea{font:12px/1.4 ui-monospace,monospace}
.nexus-page .nx-original{max-height:50vh;overflow:auto;white-space:pre-wrap;word-break:break-word;font:12px/1.4 ui-monospace,monospace;margin:8px 0 0;padding:8px;border:1px solid color-mix(in srgb,currentColor 20%,transparent);border-radius:6px}
.nexus-page .nx-check{align-items:center}
.nexus-page .nx-check input{flex:0 0 auto}
.nexus-page .nx-filters{display:flex;flex-wrap:wrap;gap:8px 12px;align-items:center;border:1px solid color-mix(in srgb,currentColor 18%,transparent);border-radius:6px;padding:8px 12px;margin:8px 0}
.nexus-page .nx-filters label{display:flex;gap:4px;align-items:center;opacity:.85}
.nexus-page .nx-filters input,.nexus-page .nx-filters select{font:inherit;color:inherit;background:transparent;border:1px solid color-mix(in srgb,currentColor 28%,transparent);border-radius:6px;padding:2px 8px}
.nexus-page .nx-filters .f-keyword input{width:22em;max-width:100%}
.nexus-page .nx-filters .f-presets{flex-basis:100%}
.nexus-page .nx-sub{margin:14px 0 4px;font-weight:600;border-top:1px solid color-mix(in srgb,currentColor 14%,transparent);padding-top:10px}
.nexus-page .nx-link,.nexus-page .nx-version{margin:6px 0;padding:6px 8px;border:1px solid color-mix(in srgb,currentColor 14%,transparent);border-radius:6px}
.nexus-page .nx-dlstatus{margin-left:10px}
.nexus-page .nx-filerow{display:flex;flex-wrap:wrap;gap:8px 12px;align-items:center;margin:8px 0}
.nexus-page .nx-filebar-slot{display:contents}
.nexus-page .nx-filebar{margin:0;display:flex;flex-wrap:wrap;gap:8px 12px;align-items:center}
.nexus-page .nx-filebar label{display:flex;gap:4px;align-items:center;opacity:.85}
.nexus-page .nx-filebar input,.nexus-page .nx-filebar select{font:inherit;color:inherit;background:transparent;border:1px solid color-mix(in srgb,currentColor 28%,transparent);border-radius:6px;padding:2px 8px}
.nexus-page .nx-filebar .f-name input{width:13em;max-width:100%}
.nexus-page .nx-filters .f-from input,.nexus-page .nx-filters .f-to input{width:11em}
.nexus-page .nx-link{font:inherit;color:var(--nx-accent);background:none;border:0;padding:0;cursor:pointer;text-decoration:underline}
.nexus-page .pager{margin:8px 0;display:flex;flex-wrap:wrap;gap:4px 10px;align-items:center}
.nexus-page .pager .cur{font-weight:600}
.nexus-page .nx-tabs{display:flex;flex-wrap:wrap;gap:4px 16px;margin:8px 0}
.nexus-page .nx-tabs a{color:inherit;opacity:.65;text-decoration:none}
.nexus-page .nx-tabs a.on{opacity:1;font-weight:600}
.nexus-page .nx-footer{display:flex;flex-wrap:wrap;justify-content:flex-end;gap:8px;position:sticky;bottom:-16px;z-index:2;background:Canvas;margin:12px -20px -16px;padding:8px 20px 16px}
.nexus-page .nx-footer .nx-btn{white-space:nowrap}
.nexus-page .nx-footer .error{flex:1 0 100%;margin:0 0 4px;text-align:left}
.nexus-page .gl-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px}
.nexus-page .gl-head h1{margin-bottom:4px}
.nexus-page .gl-sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
.nexus-page .gl-more{font-size:18px;line-height:1;padding:2px 10px}
.nexus-page .gl-list{display:flex;flex-direction:column}
.nexus-page .gl-row{display:flex;gap:12px;align-items:flex-start;padding:10px 4px;border-bottom:1px solid color-mix(in srgb,currentColor 12%,transparent)}
.nexus-page .gl-child{margin-left:32px}
.nexus-page .gl-box{flex:0 0 20px;width:20px;height:20px;margin-top:2px;border:2px solid color-mix(in srgb,currentColor 45%,transparent);border-radius:50%;background:none;padding:0;cursor:pointer;position:relative;color:inherit}
.nexus-page .gl-box:hover{border-color:var(--nx-green)}
.nexus-page .gl-box.off{cursor:default;opacity:.5}
.nexus-page .gl-box.on{background:var(--nx-green);border-color:var(--nx-green);cursor:default}
.nexus-page .gl-box.on::after{content:"";position:absolute;left:5px;top:1px;width:5px;height:10px;border:solid #fff;border-width:0 2px 2px 0;transform:rotate(45deg)}
.nexus-page .gl-main{flex:1;min-width:0}
.nexus-page .gl-title{font:inherit;font-weight:600;color:inherit;background:none;border:0;padding:0;cursor:pointer;text-align:left;word-break:break-word}
.nexus-page .gl-title:hover{text-decoration:underline}
.nexus-page .gl-sub{opacity:.65;font-size:13px;margin-top:2px;word-break:break-word}
.nexus-page .gl-pending{background:var(--nx-amber-soft);border-radius:6px;margin-bottom:4px}
.nexus-page .gl-actions,.nexus-page .gl-order{display:flex;gap:6px;flex:0 0 auto}
.nexus-page .gl-cats{display:flex;flex-wrap:wrap;gap:12px;margin:8px 0}
.nexus-page .gl-cat{display:flex;flex-direction:column;gap:2px;text-align:left;font:inherit;color:inherit;background:none;border:1px solid color-mix(in srgb,currentColor 25%,transparent);border-radius:10px;padding:10px 16px;min-width:150px;cursor:pointer}
.nexus-page .gl-cat:hover{border-color:var(--nx-accent)}
.nexus-page .gl-cat.off{opacity:.5;cursor:default}
.nexus-page .gl-cat-name{font-weight:600}
.nexus-page .gl-cat-desc{opacity:.65;font-size:12px}
.nexus-page .gl-detail-bar{display:flex;justify-content:flex-end}
.nexus-page .gl-menu-wrap{position:relative;display:inline-block}
.nexus-page .gl-menu{position:absolute;right:0;top:100%;z-index:5;min-width:160px;background:Canvas;color:CanvasText;border:1px solid color-mix(in srgb,currentColor 22%,transparent);border-radius:8px;box-shadow:0 8px 24px rgba(0,0,0,.3);padding:4px;display:flex;flex-direction:column}
.nexus-page .gl-menu-item{font:inherit;color:inherit;background:none;border:0;text-align:left;padding:6px 10px;border-radius:6px;cursor:pointer}
.nexus-page .gl-menu-item:hover{background:color-mix(in srgb,currentColor 10%,transparent)}
.nexus-page .gl-menu-item.nx-danger{color:var(--nx-rose)}
.nexus-page .gl-meta{display:flex;gap:6px;flex-wrap:wrap;margin:4px 0 8px}
.nexus-page .gl-block{margin:12px 0}
.nexus-page .gl-block-label{opacity:.65;font-size:12px;margin-bottom:2px}
.nexus-page .gl-block-text{white-space:pre-wrap;word-break:break-word}
.nexus-page .gl-hint{font-size:12px}
.nexus-page .gl-day{margin:12px 0 4px;font-weight:600;opacity:.75;font-size:13px}
.nexus-page .gl-entry{border-left:2px solid color-mix(in srgb,currentColor 20%,transparent);padding:2px 0 2px 10px;margin:6px 0}
.nexus-page .gl-entry-head{display:flex;gap:8px;align-items:center;font-size:12px}
.nexus-page .gl-entry-text,.nexus-page .gl-entry-sub{white-space:pre-wrap;word-break:break-word}
.nexus-page .gl-entry-sub{opacity:.7}
.nexus-page .gl-retracted .gl-entry-text{text-decoration:line-through;opacity:.6}
.nexus-page .gl-done .gl-title{font-weight:500}
.nexus-page .gl-metric{margin:8px 0;padding:6px 0;border-bottom:1px solid color-mix(in srgb,currentColor 12%,transparent)}
.nexus-page .gl-metric-head{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.nexus-page .gl-metric-head .nx-btn{margin-left:auto}
.nexus-page .gl-metric-fig{margin-top:2px;font-variant-numeric:tabular-nums}
.nexus-page .gl-bar{height:6px;border-radius:3px;background:color-mix(in srgb,currentColor 14%,transparent);margin-top:4px;overflow:hidden}
.nexus-page .gl-bar i{display:block;height:100%;background:var(--nx-green)}
.nexus-page .gl-review-line{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:4px}
.nexus-page .gl-review-buttons{display:flex;gap:8px;margin:6px 0}
.nexus-page .gl-linkrow{display:flex;gap:6px;align-items:center;flex-wrap:wrap}
.nexus-page .gl-link{font:inherit;color:var(--nx-accent);background:none;border:0;padding:0;cursor:pointer;text-decoration:underline}
.nexus-page .nx-dialog textarea,.nexus-page .nx-dialog input:not([type=checkbox]):not([type=radio]){width:100%;box-sizing:border-box;font:inherit;color:inherit;background:transparent;border:1px solid color-mix(in srgb,currentColor 28%,transparent);border-radius:6px;padding:4px 8px;margin:4px 0}
`;
export const NEXUS_CSS =
  NEXUS_TOKENS_CSS +
  LEGACY_CSS +
  NEXUS_SHELL_CSS +
  NEXUS_WORK_CSS +
  NEXUS_GOALS_CSS +
  NEXUS_FILES_CSS +
  NEXUS_PEOPLE_CSS +
  NEXUS_EA_CSS;
