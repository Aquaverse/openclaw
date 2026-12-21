// Pass this function to browser evaluate on an authorized X profile or Replies tab.
// Only visible post cards. No internal API, cookies, hidden app state or login handling.
export function visiblePosts() {
  const profile = location.pathname.split("/")[1].toLowerCase();
  if (
    !["x.com", "www.x.com", "twitter.com", "www.twitter.com"].includes(location.hostname) ||
    !/^[a-z0-9_]{1,15}$/.test(profile)
  ) {
    throw new Error("Open an X profile");
  }
  const capturedAt = new Date().toISOString();
  const count = (element) => {
    const value = element?.textContent?.trim();
    return value && /^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(value)
      ? Number(value.replaceAll(",", ""))
      : null;
  };
  const cards = [];
  for (const article of document.querySelectorAll('article[data-testid="tweet"]')) {
    const time = article.querySelector("time[datetime]");
    const href = time?.closest("a[href]")?.getAttribute("href");
    const match = /^\/([a-z0-9_]{1,15})\/status\/(\d+)$/i.exec(href ?? "");
    if (!match || match[1].toLowerCase() !== profile) {
      continue;
    }
    const ownPath = match[0];
    const metric = (name) =>
      count(article.querySelector('[data-testid="' + name + '"],[data-testid="un' + name + '"]'));
    cards.push({
      handle: profile,
      url: "https://x.com" + ownPath,
      at: time.dateTime,
      capturedAt,
      text: article.querySelector('[data-testid="tweetText"]')?.textContent ?? null,
      views: count(article.querySelector('a[href="' + ownPath + '/analytics"]')),
      likes: metric("like"),
      reposts: metric("retweet"),
      replies: metric("reply"),
      bookmarks: metric("bookmark"),
      type: null,
    });
  }
  return {
    handle: profile,
    coverage: "partial",
    source: location.origin + location.pathname,
    capturedAt,
    cards,
  };
}
