// Derive a Monday–Sunday review from the same snapshots the daily reader produced.
export function weekly(days, targets = {}) {
  const accounts = new Map();
  const dates = new Set();
  let monday;
  for (const day of days) {
    const instant = Date.parse(day.date + "T00:00:00Z");
    const start = instant - ((new Date(instant).getUTCDay() + 6) % 7) * 86400000;
    if (
      dates.has(day.date) ||
      !Number.isFinite(start) ||
      (monday !== undefined && start !== monday)
    ) {
      throw new Error("Use one snapshot per day in one calendar week");
    }
    monday = start;
    dates.add(day.date);
    for (const row of day.summary) {
      if (row.group === "official") {
        continue;
      }
      const group = accounts.get(row.handle) ?? [];
      group.push({ ...row, date: day.date });
      accounts.set(row.handle, group);
    }
  }
  return [...accounts].map(([handle, entries]) => {
    entries.sort((a, b) => a.date.localeCompare(b.date));
    const active = entries.filter((x) => x.status !== "休班");
    const owners = new Set(active.map((x) => x.owner));
    const complete =
      owners.size <= 1 && entries.length === 7 && active.every((x) => x.status !== "待核");
    const sum = (key) =>
      complete && active.length > 0 && active.every((x) => x[key] != null)
        ? active.reduce((n, x) => n + x[key], 0)
        : null;
    const publish = sum("publish"),
      comment = sum("comment"),
      own = sum("ownPosts"),
      passed = sum("viewsPassed");
    const first = entries[0],
      last = entries.at(-1);
    const growth =
      complete &&
      active.length &&
      first.previousFollowers > 0 &&
      first.change !== null &&
      last.change !== null &&
      Date.parse(last.snapshotAt) - Date.parse(first.previousAt) === 7 * 86400000
        ? Math.round(
            (10000 * (last.followers - first.previousFollowers)) / first.previousFollowers,
          ) / 100
        : null;
    const viewsPercent = own && passed !== null ? Math.round((10000 * passed) / own) / 100 : null;
    const daysMissed = active
      .filter((x) => x.status === "有缺口")
      .map((x) => x.date)
      .join(", ");
    const working = active.length > 0;
    const publishTarget = working ? (targets.weekPublish ?? 21) : null,
      commentTarget = working ? (targets.weekComment ?? 21) : null,
      growthTarget = working ? (targets.growth ?? 50) : null,
      viewsTarget = working ? (targets.percent ?? 50) : null;
    return {
      handle,
      owner: owners.size === 1 ? active[0].owner : null,
      days: entries.length,
      growthTarget,
      viewsTarget,
      viewsPercentGap:
        viewsPercent === null
          ? null
          : Math.max(0, Math.round((viewsTarget - viewsPercent) * 100) / 100),
      growthGap:
        growth === null ? null : Math.max(0, Math.round((growthTarget - growth) * 100) / 100),
      publishTarget,
      commentTarget,
      publishGap:
        publish === null ? null : Math.max(publishTarget - publish, sum("publishGap") ?? 0),
      commentGap:
        comment === null ? null : Math.max(commentTarget - comment, sum("commentGap") ?? 0),
      publish,
      comment,
      viewsPercent,
      growth,
      daysMissed: daysMissed || "—",
      status: !complete
        ? "待核"
        : !active.length
          ? "休班"
          : daysMissed || publish < publishTarget || comment < commentTarget
            ? "有缺口"
            : growth === null || viewsPercent === null
              ? "待核"
              : growth >= growthTarget && viewsPercent >= viewsTarget
                ? "达标"
                : "有缺口",
    };
  });
}
