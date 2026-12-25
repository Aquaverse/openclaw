// Pass this function to browser evaluate on an authorized X profile or Replies tab.
// Only visible post cards. No internal API, cookies, hidden app state or login handling.
export function visiblePosts({ date, expectedHandle, pages = 1 } = {}) {
  const profile = location.pathname.split("/")[1].toLowerCase();
  if (
    !["x.com", "www.x.com", "twitter.com", "www.twitter.com"].includes(location.hostname) ||
    !/^\/[a-z0-9_]{1,15}(?:\/with_replies)?\/?$/i.test(location.pathname) ||
    (expectedHandle !== undefined && expectedHandle.replace(/^@/, "").toLowerCase() !== profile)
  ) {
    throw new Error("Open an X profile");
  }
  if (pages !== 1) {
    if (!Number.isInteger(pages) || pages < 1 || pages > 10 || !date || !expectedHandle) {
      throw new Error("Supply a report date, original handle and 1-10 pages");
    }
    return (async () => {
      const initial = visiblePosts({ date, expectedHandle });
      const cards = new Map();
      const collect = (snapshot) => {
        if (snapshot.source !== initial.source) {
          throw new Error("X profile tab changed during scan");
        }
        for (const card of snapshot.cards) {
          if (card.views !== null || cards.get(card.url)?.views == null) {
            cards.set(card.url, card);
          }
        }
      };
      let idle = 0;
      for (let i = 0; i < pages && idle < 2; i++) {
        if (i) {
          window.scrollBy(0, Math.floor(window.innerHeight * 0.8));
          await new Promise((resolve) => {
            setTimeout(resolve, 750);
          });
        }
        const size = cards.size;
        const next = i ? visiblePosts({ date, expectedHandle }) : initial;
        collect(next);
        // Counters can render after the post, including on the first screen.
        if (next.cards.some((card) => card.views === null)) {
          await new Promise((resolve) => {
            setTimeout(resolve, 500);
          });
          collect(visiblePosts({ date, expectedHandle }));
        }
        idle = i && size === cards.size ? idle + 1 : 0;
      }
      return { ...initial, cards: [...cards.values()] };
    })();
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
    date,
    handle: profile,
    coverage: "partial",
    source: location.origin + location.pathname,
    capturedAt,
    cards,
  };
}
