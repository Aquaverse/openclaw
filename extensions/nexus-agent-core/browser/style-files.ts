export const NEXUS_FILES_CSS = `
.nx-works.nx-files .nx-wlist{display:block;position:static;height:auto;min-height:0;background:var(--nx-bg);max-width:none;margin:0;padding:32px 40px 72px;box-sizing:border-box}
.nx-works.nx-files .nx-lh{padding:0 0 14px}
.nexus-page .nx-works.nx-files .nx-wlist h1{font-size:26px;font-weight:650;letter-spacing:-.01em;line-height:1.3}
.nx-works.nx-files .nx-hello{font-size:13.5px;margin-top:4px}
.nx-ftile{flex:0 0 46px;width:46px;height:46px;border-radius:12px;display:grid;place-items:center;font-size:10.5px;font-weight:700;letter-spacing:.02em;background:var(--cs);color:var(--c);box-sizing:border-box}
/* The list head: the title never wraps, and the buttons either fit beside it or move to their own line — they never squeeze
   their own labels into a second line. */
.nx-lh-head{display:flex;align-items:center;justify-content:space-between;gap:10px 12px;flex-wrap:wrap}
.nexus-page .nx-lh-head h1{flex:none;white-space:nowrap;margin:0}
.nx-lh-actions{display:flex;flex-wrap:wrap;gap:6px;min-width:0}
.nexus-page .nx-lh-actions .nx-ib{height:28px;padding:0 8px;font-size:12px;white-space:nowrap;flex:none}
/* Search and filters use the same wide-page rhythm as the Workbench controls. */
.nexus-page .nx-filebar{display:grid;grid-template-columns:minmax(0,1fr) auto auto auto;gap:8px 10px;align-items:end;margin-top:14px}
.nexus-page .nx-filebar label{display:flex;gap:6px;align-items:center;min-width:0}
.nexus-page .nx-filebar input,.nexus-page .nx-filebar select{flex:1;min-width:0;max-width:100%;height:30px;box-sizing:border-box}
.nexus-page .nx-filebar input{width:100%;height:36px;background:var(--nx-panel);padding:0 14px;border:1px solid var(--nx-line);border-radius:20px}
.nexus-page .nx-filebar-slot .nx-filebar{grid-template-columns:minmax(0,1fr) auto auto}
.nx-file-filters{display:flex;align-items:center;flex-wrap:wrap;grid-column:1/-1;gap:8px 16px;padding:4px 0}
.nexus-page .nx-file-filters select{background:var(--nx-panel);color:var(--nx-text);border:1px solid var(--nx-line-strong);border-radius:8px;padding:0 8px}
.nexus-page .nx-file-switch{display:inline-flex;align-items:center;gap:7px;min-height:32px;cursor:pointer;white-space:nowrap;font:inherit;color:inherit;border:0;background:none;padding:0;border-radius:5px}
.nexus-page .nx-file-switch:focus-visible{outline:2px solid var(--nx-accent);outline-offset:2px}
.nx-file-switch span{display:block;box-sizing:border-box;width:30px;height:18px;border-radius:10px;padding:2px;background:var(--nx-mute)}
.nx-file-switch span::before{content:"";display:block;width:14px;height:14px;background:white;border-radius:50%}
.nx-file-switch[aria-checked=true] span{background:var(--nx-accent)}
.nx-file-switch[aria-checked=true] span::before{transform:translateX(12px)}
.nexus-page .nx-filebar .nx-btn{height:36px;padding:0 14px;border-radius:18px;white-space:nowrap}
.nx-works.nx-files .nx-seg{display:inline-flex;flex-wrap:wrap;gap:2px;padding:3px;background:var(--nx-soft);border-radius:10px;margin:0 0 10px}
.nexus-page .nx-works.nx-files .nx-seg a{border-radius:8px;padding:5px 10px;font-size:13px;color:var(--nx-sub)}
.nexus-page .nx-works.nx-files .nx-seg a:hover{background:transparent;color:var(--nx-text)}
.nexus-page .nx-works.nx-files .nx-seg a.on{background:var(--nx-panel);color:var(--nx-text);box-shadow:var(--nx-shadow-card),inset 0 -3px 0 var(--nx-tab-active)}
.nx-file-note-slot:empty{display:none}
.nx-file-note-slot{min-height:18px;margin:0 2px 10px}
.nx-file-note{margin:0;color:var(--nx-mute);font-size:12.5px;line-height:18px}
.nx-works.nx-files .nx-rows{flex:none;overflow:visible;padding:0;border:1px solid var(--nx-line);border-radius:12px;background:var(--nx-panel);box-shadow:var(--nx-shadow-card)}
.nexus-page .nx-works.nx-files button.nx-wrow{display:flex;width:100%;cursor:pointer;text-align:left;font:inherit;color:var(--nx-text);border:0;background:transparent;align-items:center;padding:12px 16px;border-radius:0;gap:14px}
.nexus-page .nx-works.nx-files .nx-rows button.nx-wrow+button.nx-wrow{border-top:1px solid var(--nx-line)}
.nexus-page .nx-works.nx-files button.nx-wrow:hover{background:var(--nx-hover)}
.nx-works.nx-files .nx-wtt{font-weight:600;font-size:14px}
.nx-works.nx-files .nx-wfoot{display:flex;align-items:center;flex-wrap:wrap;gap:8px;margin:0;padding:12px 16px;border-top:1px solid var(--nx-line)}
.nx-works.nx-files .nx-wempty{padding:32px 16px;text-align:center;border:0;background:var(--nx-panel)}
.nx-file-more{display:grid;place-items:center;color:var(--nx-mute);border-radius:50%;width:32px;height:32px;font-size:12px;letter-spacing:1px}
.nx-wrow:is(:hover,[aria-expanded=true]) .nx-file-more{background:var(--nx-soft);color:var(--nx-text)}
.nexus-page .nx-file-menu{position:fixed;z-index:2147483646;max-height:calc(100dvh - 16px);overflow:auto;box-sizing:border-box;width:min(228px,calc(100vw - 16px));padding:6px;border-radius:16px;background:var(--nx-panel);color:var(--nx-text);border:1px solid var(--nx-line);box-shadow:0 8px 28px #0002}
.nexus-page .nx-file-menu button{display:flex;align-items:center;gap:10px;border:0;border-radius:10px;padding:9px 12px;width:100%;background:transparent;color:inherit;font:inherit;font-size:14px;font-weight:500;cursor:pointer}
.nexus-page .nx-file-menu button:is(:hover,:focus-visible){background:var(--nx-soft)}
.nexus-page .nx-file-menu svg{width:18px;height:18px;fill:none;stroke:currentColor;stroke-width:1.7;stroke-linecap:round;stroke-linejoin:round}
.nexus-page .nx-file-menu hr{margin:5px 9px;border:0;border-top:1px solid var(--nx-line)}
.nexus-page .nx-file-menu .nx-file-danger{color:var(--danger,#d32f2f)}
.nexus-page .nx-body .nx-file-input{width:100%;box-sizing:border-box;padding:10px 12px;border-radius:9px}
@media (max-width:720px){
.nx-works.nx-files .nx-wlist{padding:16px 16px 48px}
.nexus-page .nx-filebar{grid-template-columns:repeat(3,minmax(0,1fr))}
.nexus-page .nx-filebar-slot .nx-filebar{grid-template-columns:repeat(2,minmax(0,1fr))}
.nexus-page .nx-filebar input{grid-column:1/-1}
.nx-files .nx-wtm{display:none}
}
`;
