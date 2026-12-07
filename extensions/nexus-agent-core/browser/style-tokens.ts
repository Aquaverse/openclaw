// Nexus follows the Control UI's resolved appearance instead of maintaining a second theme owner. The fallbacks are the
// prototype palette, so the page still renders correctly in an isolated fixture while every shipped OpenClaw theme can
// supply its own surfaces, ink, accent, status colours and typography.
export const NEXUS_TOKENS_CSS = `
.nexus-page{
--nx-bg:var(--bg,#f7f7f5);--nx-panel:var(--card,#fff);--nx-soft:var(--bg-muted,#f2f2ef);--nx-hover:var(--bg-hover,#fafaf8);
--nx-line:var(--border,#e5e7eb);--nx-line-strong:var(--border-strong,#d3d5da);
--nx-text:var(--text-strong,#202124);--nx-sub:var(--text,#5c6066);--nx-mute:var(--muted,#676b72);
--nx-accent:var(--accent,#2563eb);--nx-accent-soft:var(--accent-subtle,#eaf0fd);
--nx-tab-active:#2563eb;
--nx-blue:var(--info,#1d4ed8);--nx-blue-soft:var(--info-subtle,#eaf0fd);
--nx-green:var(--ok,#166534);--nx-green-soft:var(--ok-subtle,#e9f5ec);
--nx-amber:var(--warn,#8a3b0b);--nx-amber-soft:var(--warn-subtle,#fbf1e3);
--nx-rose:var(--danger,#b91c1c);--nx-rose-soft:var(--danger-subtle,#fcebeb);
--nx-gray:var(--muted,#676b72);--nx-gray-soft:var(--bg-muted,#efefec);
--nx-font:var(--font-body,-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif);
--nx-shadow-card:var(--shadow-sm,0 1px 2px rgba(16,17,19,.05));
--nx-shadow-menu:var(--shadow-lg,0 8px 24px rgba(16,17,19,.09));
--nx-shadow-modal:var(--shadow-xl,0 24px 64px rgba(16,17,19,.2));
}
`;
