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
