export const SHARE_MESSAGES = {
  "nav.rail.shares": ["分享管理", "Shared links"],
  "shares.quota": ["已分享 {count} 个，最多 {limit} 个", "{count} shared · Maximum {limit}"],
  "shares.default": ["已分享 {count} 个，默认上限 100 个", "{count} shared · Default limit 100"],
  "shares.full": [
    "已达到分享上限。取消一个分享后即可创建新链接。",
    "Limit reached. Revoke a link to create another.",
  ],
  "shares.loading": ["正在加载分享…", "Loading shared links…"],
  "shares.empty": [
    "暂无公开链接。在对话或资料库中分享后，链接会显示在这里。",
    "No public links yet. Links you share from chat or the library will appear here.",
  ],
  "shares.access": [
    "任何获得链接的人都可以查看，无需登录。",
    "Anyone with the link can view it without signing in.",
  ],
  "shares.chat": ["对话", "Chat"],
  "shares.job": ["定时更新", "Scheduled updates"],
  "shares.expiry": ["有效期至 {date}", "Expires {date}"],
  "shares.forever": ["长期有效", "No expiration"],
  "shares.copy": ["复制链接", "Copy link"],
  "shares.copied": ["链接已复制", "Link copied"],
  "shares.manual": ["已选中链接，请手动复制。", "Link selected. Copy it manually."],
  "shares.revoke": ["取消分享", "Revoke link"],
  "shares.confirm": [
    "取消分享“{name}”？原链接将立即失效，已授权的任务也无法再更新此链接。",
    "Revoke the link for “{name}”? It will stop working immediately, including for scheduled updates.",
  ],
  "shares.revoked": ["分享已取消，原链接已失效。", "Link revoked. It no longer works."],
  "shares.loadError": [
    "无法加载分享。请检查登录状态和网络连接后刷新。",
    "Could not load shared links. Check your sign-in and network, then refresh.",
  ],
  "shares.revokeError": [
    "取消分享失败，请刷新列表后重试。",
    "Could not revoke the link. Refresh the list and try again.",
  ],
  "shares.link": ["公开链接", "Public link"],
  "shares.title": ["公开分享", "Public share"],
  "shares.check": ["正在查询分享链接…", "Checking for a shared link…"],
  "shares.publish": ["创建公开链接", "Publish link"],
  "shares.update": ["更新原链接", "Update link"],
  "shares.failed": [
    "分享失败，请检查登录状态、文件大小和分享服务后重试。",
    "Sharing failed. Check sign-in, file size and service availability.",
  ],
  "shares.snapshot": ["只发布当前文件的副本。", "Only a snapshot of this file is published."],
} as const;
