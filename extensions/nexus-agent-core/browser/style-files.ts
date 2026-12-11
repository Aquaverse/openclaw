// The Library destination of the host's left rail: the type tile of a file row, the head of the list (title plus the write
// buttons) and the filter row that the page moves into the list. Like the Workbench and Collaboration, the Library is a
// full-width list first; selecting one file replaces it with a full detail page.
export const NEXUS_FILES_CSS = `
.nx-works.nx-files .nx-wlist{display:block;position:static;height:auto;min-height:0;background:var(--nx-bg);max-width:none;margin:0;padding:32px 40px 72px;box-sizing:border-box}
.nx-works.nx-files.nx-auto .nx-detail{display:none}
.nx-works.nx-files.nx-picked .nx-wlist{display:none}
.nx-works.nx-files .nx-lh{padding:0 0 14px}
.nexus-page .nx-works.nx-files .nx-wlist h1{font-size:26px;font-weight:650;letter-spacing:-.01em;line-height:1.3}
.nx-works.nx-files .nx-hello{font-size:13.5px;margin-top:4px}
.nx-ftile{flex:0 0 46px;width:46px;height:46px;border-radius:12px;display:grid;place-items:center;font-size:10.5px;font-weight:700;letter-spacing:.02em;background:var(--cs);color:var(--c);box-sizing:border-box}
.nx-ftile.lg{flex:0 0 56px;width:56px;height:56px;border-radius:14px;font-size:12px}
/* The list head: the title never wraps, and the buttons either fit beside it or move to their own line — they never squeeze
   their own labels into a second line. */
.nx-lh-head{display:flex;align-items:center;justify-content:space-between;gap:10px 12px;flex-wrap:wrap}
.nexus-page .nx-lh-head h1{flex:none;white-space:nowrap;margin:0}
.nx-lh-actions{display:flex;flex-wrap:wrap;gap:6px;min-width:0}
.nexus-page .nx-lh-actions .nx-ib{height:28px;padding:0 8px;font-size:12px;white-space:nowrap;flex:none}
/* Search and filters use the same wide-page rhythm as the Workbench controls. */
.nexus-page .nx-filebar{display:grid;grid-template-columns:minmax(220px,2fr) repeat(4,minmax(132px,1fr)) auto auto;gap:8px 10px;align-items:end;margin-top:14px}
.nexus-page .nx-filebar label{display:flex;gap:6px;align-items:center;min-width:0}
.nexus-page .nx-filebar input,.nexus-page .nx-filebar select{flex:1;min-width:0;max-width:100%;height:30px;box-sizing:border-box}
.nexus-page .nx-filebar .f-name input{width:auto}
.nexus-page .nx-filebar .nx-btn{height:30px;padding:0 12px;white-space:nowrap}
.nx-works.nx-files .nx-seg{display:inline-flex;flex-wrap:wrap;gap:2px;padding:3px;background:var(--nx-soft);border-radius:10px;margin:0 0 10px}
.nexus-page .nx-works.nx-files .nx-seg a{border-radius:8px;padding:5px 10px;font-size:13px;color:var(--nx-sub)}
.nexus-page .nx-works.nx-files .nx-seg a:hover{background:transparent;color:var(--nx-text)}
.nexus-page .nx-works.nx-files .nx-seg a.on{background:var(--nx-panel);color:var(--nx-text);box-shadow:var(--nx-shadow-card),inset 0 -3px 0 var(--nx-tab-active)}
.nx-file-note-slot{min-height:18px;margin:0 2px 10px}
.nx-file-note{margin:0;color:var(--nx-mute);font-size:12.5px;line-height:18px}
.nx-works.nx-files .nx-rows{flex:none;overflow:visible;padding:0;border:1px solid var(--nx-line);border-radius:12px;background:var(--nx-panel);box-shadow:var(--nx-shadow-card)}
.nexus-page .nx-works.nx-files a.nx-wrow{align-items:center;padding:12px 16px;border-radius:0;gap:14px}
.nexus-page .nx-works.nx-files .nx-rows a.nx-wrow+a.nx-wrow{border-top:1px solid var(--nx-line)}
.nexus-page .nx-works.nx-files a.nx-wrow:hover{background:var(--nx-hover)}
.nx-works.nx-files .nx-wtt{font-weight:600;font-size:14px}
.nx-works.nx-files .nx-wfoot{margin:12px 0 0;padding:0 2px}
.nx-works.nx-files .nx-wempty{padding:32px 16px;text-align:center;border:0;background:var(--nx-panel)}
.nexus-page .nx-works.nx-files .nx-dw{max-width:1000px;padding:28px 32px 80px}
.nexus-page .nx-works.nx-files .nx-top{margin-bottom:8px}
.nexus-page .nx-works.nx-files.nx-picked .nx-top .nx-back{display:inline-flex}
@media (max-width:1180px){
  .nexus-page .nx-filebar{grid-template-columns:repeat(3,minmax(0,1fr))}
  .nexus-page .nx-filebar .f-name{grid-column:1/-1}
}
@media (max-width:720px){
  .nx-works.nx-files .nx-wlist{padding:16px 16px 48px}
  .nexus-page .nx-works.nx-files .nx-dw{padding:20px 16px 64px}
  .nexus-page .nx-filebar{grid-template-columns:minmax(0,1fr) minmax(0,1fr)}
  .nexus-page .nx-filebar .f-name{grid-column:1/-1}
}
`;
