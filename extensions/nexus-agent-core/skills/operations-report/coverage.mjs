// Resolve identity against the original roster and observed profile, never guessed aliases.
export const handle = (value) =>
  String(value ?? "")
    .trim()
    .replace(/^@/, "")
    .toLowerCase();
const profilePattern =
  /^https:\/\/(?:(?:www|mobile)\.)?(?:x|twitter)\.com\/([a-z0-9_]{1,15})(\/with_replies)?\/?(?:[?#].*)?$/i;

export function collectPages(accounts, captures, date, localDay, review) {
  const pages = new Map();
  const posts = [];
  for (const page of captures ?? []) {
    const match = profilePattern.exec(page.source);
    const name = handle(page.handle);
    if (!match || handle(match[1]) !== name || !accounts.has(name) || page.date !== date) {
      for (const affected of new Set([name, handle(match?.[1])])) {
        if (accounts.has(affected) || affected === name) {
          review.push({
            url: page.source,
            handle: affected,
            reason: "采集账号、原始链接或日期不一致",
          });
        }
      }
      continue;
    }
    const tabs = pages.get(name) ?? new Map();
    pages.set(name, tabs);
    const tab = match[2] ? "replies" : "posts";
    tabs.set(tab, page.coverage ?? "partial");
    if (["403", "login", "blocked"].includes(page.coverage)) {
      continue;
    }
    for (const card of page.cards ?? []) {
      if (handle(card.handle) !== name || !localDay(card.at)) {
        review.push({ url: card.url, handle: name, reason: "原帖账号或发布时间待核" });
      } else if (localDay(card.at) === date) {
        posts.push(card);
      }
    }
  }
  for (const [name, account] of accounts) {
    const profile = profilePattern.exec(account.source);
    if (profile && handle(profile[1]) !== name) {
      review.push({
        url: account.source,
        handle: name,
        reason: "名单与原始账号不符，请核对脱敏前的来源",
      });
    }
    if (captures) {
      const tabs = pages.get(name);
      const missing = ["posts", "replies"].filter((tab) => tabs?.get(tab) !== "complete");
      const failure = missing
        .map((tab) => tabs?.get(tab))
        .find((v) => ["403", "login", "blocked"].includes(v));
      accounts.set(name, {
        ...account,
        coverage: failure ?? (missing.length ? "partial" : "complete"),
        missing,
      });
    }
  }
  return posts;
}
