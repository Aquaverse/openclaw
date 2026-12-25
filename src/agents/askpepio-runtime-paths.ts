import { homedir } from "node:os";
import { fileURLToPath } from "node:url";

// Derive the pin from the loaded Gateway, never the mutable current symlink or a
// user-supplied prompt. A Gateway draining during upgrade keeps its own build.
export function resolveAskPepioRuntimePaths(moduleUrl: string, home: string) {
  if (!moduleUrl.startsWith("file:")) {
    return undefined;
  }
  const root = "/.askpepio/runtime/";
  const packagePath = "/lib/node_modules/openclaw/";
  const file = fileURLToPath(moduleUrl);
  if (!file.startsWith(home + root)) {
    return undefined;
  }
  const build = file.slice((home + root).length).split("/", 1)[0];
  if (
    !build ||
    build === "current" ||
    !file.startsWith(home + root + build + packagePath + "dist/")
  ) {
    return undefined;
  }
  const concrete = root + build + packagePath;
  const stable = root + "current" + packagePath;
  function relative(filePath: string, prefix: string) {
    const base = filePath.startsWith("~/") ? "~" : home;
    if (!filePath.startsWith(base + prefix)) {
      return undefined;
    }
    const suffix = filePath.slice((base + prefix).length);
    if (
      !/^(?:(?:custodian-)?skills|docs)(?:\/|$)/u.test(suffix) ||
      suffix.split("/").some((part) => part === ".." || part === ".")
    ) {
      return undefined;
    }
    return { base, suffix };
  }
  return {
    project(prompt: string) {
      if (!prompt.includes(concrete)) {
        return prompt;
      }
      return prompt.replace(
        /^(?:[ \t]*<location>([^<\n]+)<\/location>|Docs: ([^\n]+))$/gmu,
        (line: string, location: string | undefined, docs: string) => {
          const source = location ?? docs;
          const match = relative(source, concrete);
          if (
            !match ||
            (location ? !match.suffix.endsWith("/SKILL.md") : match.suffix !== "docs")
          ) {
            return line;
          }
          return line.replace(source, () => match.base + stable + match.suffix);
        },
      );
    },
    resolveRead(filePath: string) {
      const match = relative(filePath, stable);
      return match ? home + concrete + match.suffix : filePath;
    },
  };
}

export const askPepioRuntimePaths = resolveAskPepioRuntimePaths(import.meta.url, homedir());
