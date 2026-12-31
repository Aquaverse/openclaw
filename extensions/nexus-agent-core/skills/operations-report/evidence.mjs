// Only aggregate verified, ordered matches. Never copy person keys to a report.
const present = (x) => typeof x === "string" && x.trim().length > 0;
const cohort = (ids) =>
  Array.isArray(ids) && ids.every(present) ? new Set(ids.map((x) => x.trim())) : null;

export function transition(row) {
  const { step, period, source, channel, dedup, linkage } = row;
  const base = cohort(row.entrants);
  const outcomes = cohort(row.converted);
  const verified =
    row.verified === true &&
    [step, period, source, channel, dedup, linkage].every(present) &&
    base &&
    outcomes;
  const converted = verified ? [...outcomes].filter((id) => base.has(id)).length : null;
  const measurable = verified && base.size > 0;
  return {
    step,
    period,
    source,
    channel,
    dedup,
    linkage,
    entrants: verified ? base.size : null,
    converted,
    lost: verified ? base.size - converted : null,
    conversionPercent: measurable ? Math.round((10000 * converted) / base.size) / 100 : null,
    reason: measurable
      ? "—"
      : present(row.reason)
        ? row.reason
        : verified
          ? "分母为零"
          : "缺少授权、事件明细或同一渠道的关联依据",
    impact: measurable ? "—" : present(row.impact) ? row.impact : "本环节转化率无法核算",
    alternative: measurable
      ? "—"
      : present(row.alternative)
        ? row.alternative
        : "请核对同周期授权导出及渠道关联记录",
  };
}

export function staffTotals(summary, expectedAccounts) {
  const teams = new Map();
  for (const row of summary) {
    if (row.group === "official" || !present(row.owner)) {
      continue;
    }
    const owner = row.owner.trim();
    const rows = teams.get(owner) ?? [];
    rows.push(row);
    teams.set(owner, rows);
  }
  return [...teams].map(([owner, rows]) => {
    const active = rows.filter((x) => x.status !== "休班");
    const sum = (key) =>
      active.length && active.every((x) => x[key] != null)
        ? active.reduce((n, x) => n + x[key], 0)
        : null;
    // Sum account deficits separately. Extra work never clears another account's deficit.
    return {
      owner,
      expectedAccounts,
      assignedAccounts: rows.length,
      handle: rows.map((x) => x.handle).join(", "),
      publishTarget: sum("publishTarget"),
      publish: sum("publish"),
      publishGap: sum("publishGap"),
      commentTarget: sum("commentTarget"),
      comment: sum("comment"),
      commentGap: sum("commentGap"),
      status:
        rows.length < expectedAccounts
          ? "待核"
          : !active.length
            ? "休班"
            : active.some((x) => x.status === "待核")
              ? "待核"
              : active.some((x) => x.status === "有缺口")
                ? "有缺口"
                : "达标",
    };
  });
}
