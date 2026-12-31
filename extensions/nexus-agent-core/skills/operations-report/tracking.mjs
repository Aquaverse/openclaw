// Match only within an explicitly checked project and journey step. Never modify a remote issue.
export function trackFeedback({ feedback = [], issues = [], checkedProjects = [] }) {
  const keyOf = (row) =>
    JSON.stringify(
      [row.project, row.step, row.symptom].map((s) =>
        String(s ?? "")
          .normalize("NFKC")
          .trim()
          .toLowerCase(),
      ),
    );
  const rows = new Map();
  for (const item of feedback) {
    const key = keyOf(item);
    const prior = rows.get(key);
    if (prior) {
      prior.source = [...new Set([prior.source, item.source].filter(Boolean))].join("\n");
      if (
        prior.actual !== item.actual ||
        prior.expected !== item.expected ||
        prior.version !== item.version
      ) {
        prior.status = "复现条件待核";
      }
      continue;
    }
    const matches = issues.filter((x) => keyOf(x) === key && x.id);
    const match = matches.length === 1 ? matches[0] : undefined;
    const status = ![item.project, item.step, item.symptom, item.source].every(
      (s) => typeof s === "string" && s.trim(),
    )
      ? "证据不足"
      : !checkedProjects.includes(item.project)
        ? "未核对现有问题"
        : matches.length > 1
          ? "多个候选待核"
          : !match
            ? "草稿"
            : match.state === "open"
              ? "关联跟进"
              : "待复测";
    rows.set(key, {
      project: item.project,
      step: item.step,
      symptom: item.symptom,
      version: item.version,
      expected: item.expected,
      actual: item.actual,
      impact: item.impact,
      suggestion: item.suggestion,
      source: item.source,
      issue: match?.id,
      priority: match?.priority ?? item.priority,
      owner: match?.owner ?? item.owner,
      retest: item.retest,
      status,
    });
  }
  return [...rows.values()];
}

const nonblank = (value) => typeof value === "string" && value.trim().length > 0;
export function metricEvidence(metrics, dictionary) {
  const rows = dictionary
    ? dictionary.map(({ name, definition, period }) => {
        const named = metrics.filter((m) => m.name === name);
        const matches = named.filter((m) => m.period === period);
        const observed = matches[0];
        if (matches.length !== 1) {
          return {
            name,
            definition,
            period,
            reason: matches.length
              ? "重复记录，请核实唯一来源"
              : named.length
                ? "周期与指标表不符"
                : "未提供本项数据",
          };
        }
        if (observed.definition !== definition) {
          return {
            ...observed,
            name,
            definition,
            period,
            value: null,
            reason: ["定义或周期与指标表不符", observed.reason].filter(nonblank).join(" · "),
          };
        }
        return observed;
      })
    : metrics;
  return rows.map(({ name, definition, period, source, value, reason, impact, alternative }) => {
    const documented = [name, definition, period, source].every(nonblank);
    const known = Number.isFinite(value) && documented;
    return {
      name,
      definition,
      period,
      source,
      value: known ? value : null,
      reason: known
        ? "—"
        : [!documented && "缺少指标定义、周期或来源", nonblank(reason) && reason.trim()]
            .filter(Boolean)
            .join(" · ") || "未取得数据",
      impact: known ? "—" : nonblank(impact) ? impact.trim() : "无法核算该指标",
      alternative: known
        ? "—"
        : nonblank(alternative)
          ? alternative.trim()
          : "请提供同周期授权导出",
    };
  });
}
export function releaseEvidence(changes) {
  const link = (value) =>
    nonblank(value) && /^https:\/\/[^\s/]+(?:\/[^\s]*)?$/i.test(value) && URL.canParse(value);
  return changes.map(
    ({
      baseline,
      version,
      actual,
      source,
      releaseUrl,
      pageEvidence,
      testedVersion,
      verified,
      published,
    }) => {
      const matched =
        verified === true &&
        [baseline, version, actual, pageEvidence].every(nonblank) &&
        baseline.trim() !== version.trim() &&
        testedVersion === version &&
        link(source) &&
        link(releaseUrl);
      return {
        baseline,
        version,
        actual,
        source,
        releaseUrl,
        pageEvidence,
        testedVersion,
        status: published === false ? "未发布" : matched ? "已核实" : "证据不足",
      };
    },
  );
}
