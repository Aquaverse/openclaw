import { existsSync, realpathSync } from "node:fs";
import path from "node:path";
import { resolveStateDir } from "../config/state-dir.js";
const runtimeRoot = path.resolve(path.dirname(process.execPath), "../..");
// PKG Node lives under tools. The app seeds Bun as runtime/<build>/bin/bun
// and launchd uses runtime/service/bun. Only follow this profile's runtime link.
function desktopResources() {
  if (process.platform !== "darwin") {
    return runtimeRoot;
  }
  const bin = path.dirname(process.execPath);
  const root = path.basename(bin) === "service" ? path.dirname(bin) : runtimeRoot;
  if (
    path.basename(root) !== "tools" &&
    (path.basename(root) !== "runtime" || root !== path.join(resolveStateDir(), "runtime"))
  ) {
    return runtimeRoot;
  }
  const link = path.join(root, "askpepio-app-resources");
  return existsSync(link) ? realpathSync(link) : runtimeRoot;
}
export function desktopResourcesInfo() {
  const resources = desktopResources();
  const bundled =
    path.basename(resources) === "Resources" &&
    path.basename(path.dirname(resources)) === "Contents";
  return { resources, bundled };
}
