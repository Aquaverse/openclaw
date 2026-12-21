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
    const complete = entries.length === 7 && active.every((x) => x.status !== "待核");
    const sum = (key) =>
      complete && active.every((x) => x[key] != null)
        ? active.reduce((n, x) => n + x[key], 0)
        : null;
    const publish = sum("publish"),
      comment = sum("comment"),
      own = sum("ownPosts"),
      passed = sum("viewsPassed");
    const first = entries[0],
      last = entries.at(-1);
    const growth =
      entries.length === 7 &&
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
    return {
      handle,
      days: entries.length,
      publish,
      comment,
      viewsPercent,
      growth,
      daysMissed: daysMissed || "—",
      status: !complete
        ? "待核"
        : !active.length
          ? "休班"
          : daysMissed ||
              publish < (targets.weekPublish ?? 21) ||
              comment < (targets.weekComment ?? 21)
            ? "有缺口"
            : growth === null || viewsPercent === null
              ? "待核"
              : growth >= (targets.growth ?? 50) && viewsPercent >= (targets.percent ?? 50)
                ? "达标"
                : "有缺口",
    };
  });
}
