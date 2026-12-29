import path from "node:path";
import {
  findPluginCapturedPackage,
  type PluginPackageCapture,
} from "./plugin-package-metadata-capture.js";

// One index per capture, shared with first-demand resolution. Generated roots
// and links always end in node_modules/name or node_modules/@scope/name.
// Keep Windows case and drive handling with the existing path comparator.
export function createGenerationPackageIndex(
  packages: ReadonlyMap<string, PluginPackageCapture>,
  directory: string,
) {
  const roots = new Map<string, PluginPackageCapture>();
  return {
    add(root: string, owner: PluginPackageCapture) {
      if (process.platform !== "win32") {
        roots.set(root, owner);
      }
    },
    find(filename: string) {
      if (process.platform === "win32") {
        return findPluginCapturedPackage(packages, filename, directory);
      }
      const file = path.resolve(filename);
      const marker = "/node_modules/";
      const at = file.lastIndexOf(marker);
      if (at < 0 || file.endsWith("/node_modules") || !file.startsWith(directory + "/")) {
        return undefined;
      }
      const start = at + marker.length;
      let end = file.indexOf("/", start);
      if (file[start] === "@" && end >= 0) {
        end = file.indexOf("/", end + 1);
      }
      const root = end < 0 ? file : file.slice(0, end);
      const owner = roots.get(root);
      return owner ? { owner, root } : undefined;
    },
  };
}
