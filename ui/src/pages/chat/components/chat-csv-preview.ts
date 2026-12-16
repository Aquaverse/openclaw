export function isCsvFile(file: { name: string; mimeType?: string }) {
  return /\.csv$/i.test(file.name) || /^text\/csv(?:;|$)/i.test(file.mimeType ?? "");
}

// Fall back to plain text for malformed files or large DOMs.
export function csvRows(text: string) {
  if (!text || text.length > 1_000_000) {
    return null;
  }
  const rows: string[][] = [];
  let row: string[] = [];
  let cells = 0;
  let cursor = text.startsWith("\uFEFF") ? 1 : 0;
  const field = /(?:"((?:[^"]|"")*)"|([^",\r\n]*))(,|\r\n?|\n|$)/y;
  while (cursor < text.length) {
    field.lastIndex = cursor;
    const match = field.exec(text);
    if (!match || ++cells > 10000) {
      return null;
    }
    cursor = field.lastIndex;
    row.push(match[1]?.replaceAll('""', '"') ?? match[2] ?? "");
    if (match[3] === ",") {
      if (cursor < text.length) {
        continue;
      }
      row.push("");
    }
    if (rows[0] && row.length !== rows[0].length) {
      return null;
    }
    rows.push(row);
    row = [];
  }
  return rows.length ? rows : null;
}
