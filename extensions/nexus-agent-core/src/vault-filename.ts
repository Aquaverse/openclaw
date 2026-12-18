import type { VaultFileRecord } from "./store/vault-types.js";

const uuidGroups = [8, 4, 4, 4, 12];
const uuidPattern = uuidGroups.map((n) => "[a-f0-9]".repeat(n)).join("-");
const suffix = new RegExp(`---${uuidPattern}(?=\\.[a-z0-9]{1,16}$|$)`, "i");

// The media store appends ---<uuid> to staged attachments. Keep the original record
// for file operations (notably publish, which checks the stored name and content hash).
export function vaultDisplayName(file: Pick<VaultFileRecord, "source" | "displayName">): string {
  const name = file.displayName;
  if (file.source !== "chat" && file.source !== "task_output") {
    return name;
  }
  const match = suffix.exec(name);
  return match?.index
    ? name.slice(0, match.index) + name.slice(match.index + match[0].length)
    : name;
}

// SQLite GLOB uses the same character classes. Match a visible stem and extension
// across the staging suffix before pagination, treating user input literally.
export function vaultNameCondition(query: string, params: (string | number)[]): string {
  const literal = "instr(lower(f.display_name), lower(?)) > 0";
  params.push(query);
  const dot = query.lastIndexOf(".");
  if (dot < 1 || !/^[a-z0-9]{1,16}$/i.test(query.slice(dot + 1))) {
    return literal;
  }
  const stem = query.slice(0, dot).replace(/[[*?]/g, "[$&]");
  params.push(`*${stem}---${uuidPattern}${query.slice(dot)}*`);
  return `(${literal} OR (f.source IN ('chat','task_output') AND lower(f.display_name) GLOB lower(?)))`;
}
