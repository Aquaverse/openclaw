import { webSearchSetupNotice } from "../system-prompt-tool-list.js";
function promptSections(text: string): Map<string, string> {
  const sections = new Map<string, string>();
  // This optional line is rendered inside the large, otherwise stable Tooling
  // section. Compare it independently without changing the stored prompt bytes.
  const notice = webSearchSetupNotice();
  for (const section of text.split(/(?=^## )/m)) {
    const lineEnd = section.indexOf("\n");
    const heading = section.startsWith("## ")
      ? section.slice(0, lineEnd < 0 ? section.length : lineEnd)
      : "";
    const separateNotice = heading === "## Tooling" && section.includes(`\n${notice}\n`);
    if (separateNotice) {
      sections.set("## Web Search Setup", `## Web Search Setup\n${notice}`);
    }
    const body = separateNotice ? section.replace(`\n${notice}\n`, "\n") : section;
    sections.set(heading, (sections.get(heading) ?? "") + body);
  }
  return sections;
}

// Compare rendered sections, but never put the sections themselves in diagnostics.
export function promptDelta(previous: string, current: string) {
  const before = promptSections(previous);
  const sections: string[] = [];
  for (const [heading, section] of promptSections(current)) {
    if (before.get(heading) !== section) {
      sections.push(section);
    }
    before.delete(heading);
  }
  for (const heading of before.keys()) {
    sections.push(`${heading}\n(removed)`);
  }
  const changedChars =
    sections.reduce((size, section) => size + section.length, 0) +
    Math.max(0, sections.length - 1) * 2;
  const identity = /^You are a personal assistant running inside (OpenClaw|AskPepio)\./m;
  const runtime = /\.askpepio\/runtime\/([^/\s]+)\//;
  const oldBuild = runtime.exec(previous)?.[1];
  const newBuild = runtime.exec(current)?.[1];
  const reason =
    identity.exec(previous)?.[1] !== identity.exec(current)?.[1]
      ? "identity"
      : oldBuild && newBuild && oldBuild !== newBuild
        ? "runtime-path"
        : changedChars > 4096
          ? "large-delta"
          : undefined;
  return {
    sections,
    refresh: reason ? { reason, changedSections: sections.length, changedChars } : undefined,
  };
}
