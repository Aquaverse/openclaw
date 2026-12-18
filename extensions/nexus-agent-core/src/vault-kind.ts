// File filters prefer the detected type. Generic uploads can use a filename hint for listing only.
// This never changes the stored type or how a file is served.
// No node or DOM imports: this file is bundled into the Control UI module as well.

export const FILE_KINDS = ["text", "image", "pdf", "office", "other"] as const;
export type FileKind = (typeof FILE_KINDS)[number];

export function parseFileKind(raw: unknown): FileKind | undefined {
  return typeof raw === "string" && (FILE_KINDS as readonly string[]).includes(raw)
    ? (raw as FileKind)
    : undefined;
}

// Fixed fragments over the lower-cased media type: nothing from a request is ever put into the SQL text.
const TEXT_SUFFIXES = [
  "txt",
  "text",
  "md",
  "markdown",
  "mdx",
  "rst",
  "log",
  "csv",
  "tsv",
  "json",
  "jsonl",
  "ndjson",
  "xml",
  "yaml",
  "yml",
  "toml",
  "ini",
  "conf",
  "cfg",
  "html",
  "htm",
  "css",
  "js",
  "jsx",
  "ts",
  "tsx",
  "py",
  "sh",
  "sql",
  "java",
  "c",
  "cpp",
  "h",
  "go",
  "rs",
  "rb",
  "swift",
];

export function textFileExtension(name: string): string | undefined {
  const ext = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase();
  return ext && TEXT_SUFFIXES.includes(ext) ? ext : undefined;
}

const TEXT_SUFFIX_SQL = TEXT_SUFFIXES.map((ext) => `lower(f.display_name) LIKE '%.${ext}'`).join(
  " OR ",
);
const KIND_SQL: Record<Exclude<FileKind, "other">, (m: string) => string> = {
  text: (m) =>
    `(${m} LIKE 'text/%' OR ${m} IN ('application/json','application/xml','application/x-yaml','application/yaml','application/javascript','application/x-ndjson','application/markdown','application/toml','application/sql')
    OR (${m} IN ('application/octet-stream','binary/octet-stream','') AND (${TEXT_SUFFIX_SQL})) OR ${m} LIKE '%+json' OR ${m} LIKE '%+xml')`,
  image: (m) => `${m} LIKE 'image/%'`,
  pdf: (m) => `${m} = 'application/pdf'`,
  office: (m) =>
    `(${m} LIKE 'application/vnd.openxmlformats-officedocument.%' OR ${m} LIKE 'application/vnd.ms-%' OR ${m} = 'application/msword' OR ${m} LIKE 'application/vnd.oasis.opendocument.%')`,
};

/** The vault list joins files (f) to their stored objects (o). */
export function kindCondition(kind: FileKind): string {
  const m = "lower(o.mime)";
  if (kind === "other") {
    return `NOT (${Object.values(KIND_SQL)
      .map((sql) => sql(m))
      .join(" OR ")})`;
  }
  return KIND_SQL[kind](m);
}
