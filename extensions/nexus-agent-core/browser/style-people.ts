// The People page reuses the Work page's two-pane layout (style-work.ts); these rules only add what is its own: the title row
// with its add button, the "to confirm" rows with a button, and the three big counts of a person.
export const NEXUS_PEOPLE_CSS = `
.nx-lhr{display:flex;align-items:center;justify-content:space-between;gap:12px}
.nx-person-avatar{width:38px;height:38px;border-radius:50%;display:grid;place-items:center;flex:none;background:var(--cs);color:var(--c);font-size:14px;font-weight:700;text-transform:uppercase}
.nx-person-copy{display:flex;flex-direction:column;gap:2px;min-width:0}
.nx-person-role{color:var(--nx-sub);font-size:12.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.nx-person-related{display:flex;align-items:center;justify-content:flex-end;gap:6px;flex-wrap:wrap;min-width:0;margin-left:auto}
.nx-person-related-item{padding:3px 8px;border-radius:7px;background:var(--nx-soft);color:var(--nx-sub);font-size:12px;line-height:1.35;white-space:nowrap}
.nx-people-group{margin-top:10px}
.nx-people-group:first-child{margin-top:0}
.nx-people-group-head{display:flex;align-items:center;gap:6px;padding:10px 12px 6px;color:var(--nx-sub);font-size:13px;font-weight:650}
.nx-people-group-head .nx-n{color:var(--nx-mute);font-weight:500;font-variant-numeric:tabular-nums}
.nx-people .nx-prow{align-items:flex-start}
.nx-people .nx-prow .nx-btn{align-self:center;flex:none}
.nx-people .nx-pst{grid-template-columns:repeat(3,minmax(0,1fr));gap:16px;text-align:center}
.nx-pn{display:flex;flex-direction:column;gap:4px}
.nx-pnn{font-size:28px;font-weight:650;font-variant-numeric:tabular-nums}
.nx-pnl{font-size:12px;color:var(--nx-mute)}
.nx-pn-late .nx-pnn{color:var(--nx-rose)}
.nx-people .nx-ptabs{padding:28px 0 0}
.nx-people .nx-box>.nx-cm-hint{margin:0;padding:10px 20px 14px}
.nexus-page .nx-pick{flex:1;min-width:0}
.nexus-page .nx-pick-chips{display:flex;flex-wrap:wrap;gap:6px;margin:4px 0}
.nexus-page .nx-pick-chip{display:inline-flex;align-items:center;gap:6px;border:1px solid var(--nx-line);border-radius:999px;padding:2px 6px 2px 12px;background:var(--nx-soft)}
.nexus-page .nx-pick-chip button{border:0;background:none;cursor:pointer;color:var(--nx-mute);font:inherit;padding:0 4px}
.nexus-page .nx-pick-list{border:1px solid var(--nx-line);border-radius:8px;background:var(--nx-panel);max-height:190px;overflow:auto;margin-top:4px}
.nexus-page .nx-pick-item{display:flex;justify-content:space-between;gap:12px;width:100%;text-align:left;border:0;background:none;font:inherit;color:inherit;padding:7px 12px;cursor:pointer}
.nexus-page .nx-pick-item:hover{background:var(--nx-hover)}
.nexus-page .nx-pick-rel{color:var(--nx-mute);font-size:12px}
.nexus-page .nx-pick-list .muted{margin:0;padding:7px 12px}
.nexus-page .nx-checks{display:flex;flex-direction:column;gap:2px;max-height:170px;overflow:auto}
.nexus-page .nx-check{display:flex;align-items:center;gap:8px;padding:3px 0;cursor:pointer}
.nx-people .nx-callout p{margin:0 0 8px}
.nx-people .nx-callout p:last-child{margin-bottom:0}
.nexus-page .nx-cl-bar{margin:12px 0 8px}
.nexus-page .nx-cl-bar input[type=search]{width:18em;max-width:100%;font:inherit;color:inherit;background:transparent;border:1px solid color-mix(in srgb,currentColor 28%,transparent);border-radius:6px;padding:3px 8px}
.nexus-page .nx-cl-sel{display:flex;flex-wrap:wrap;gap:8px 14px;align-items:center;margin:8px 0;padding:8px 12px;border:1px solid var(--nx-line);border-radius:8px}
.nexus-page .nx-cl-sel .nx-danger{margin-left:auto}
.nexus-page .nx-cl-list{border:1px solid var(--nx-line);border-radius:8px;overflow:hidden}
.nexus-page .nx-cl-list>.muted{margin:0;padding:14px 12px}
.nexus-page .nx-cl-row{display:flex;align-items:center;gap:12px;padding:8px 12px;border-bottom:1px solid var(--nx-line);cursor:pointer}
.nexus-page .nx-cl-row:last-child{border-bottom:0}
.nexus-page .nx-cl-row:hover{background:var(--nx-hover)}
.nexus-page .nx-cl-info{display:flex;flex-direction:column;gap:2px;min-width:0}
.nexus-page .nx-cl-name{font-weight:600;word-break:break-word}
.nexus-page .nx-cl-meta{font-size:12px;word-break:break-word}
.nexus-page .nx-cl-pager{margin:10px 0}
@media (max-width:860px){.nx-people .nx-pst{grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}}
`;
