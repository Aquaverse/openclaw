import fs from "node:fs";
import path from "node:path";
import { formatTimestamp } from "./timestamps.js";

// launchd holds its original descriptors for the lifetime of the job. Leave them
// available for early startup, native diagnostics and failures of this sink.
export function desktopGatewayLog(env: NodeJS.ProcessEnv, stdout = 1, stderr = 2) {
  const dir = env.OPENCLAW_PRODUCT_LOG_DIR;
  const prefix = env.OPENCLAW_LOG_PREFIX;
  if (
    !dir ||
    !path.isAbsolute(dir) ||
    !prefix ||
    !/^gateway-askpepio(?:-ap-[a-z0-9-]+)?$/.test(prefix) ||
    !/^ai\.pepio(?:\.|$)/.test(env.OPENCLAW_LAUNCHD_LABEL ?? "")
  ) {
    return;
  }
  try {
    const target = fs.lstatSync(path.join(dir, prefix + ".log"));
    if (
      !target.isFile() ||
      ![stdout, stderr].every((fd) => {
        const stream = fs.fstatSync(fd);
        return stream.dev === target.dev && stream.ino === target.ino;
      })
    ) {
      return;
    }
  } catch {
    return;
  }
  return (line: string, now = new Date()) => {
    try {
      const day = formatTimestamp(now, { style: "long" }).slice(0, 10);
      const fd = fs.openSync(
        path.join(dir, prefix + "-" + day + ".log"),
        fs.constants.O_WRONLY |
          fs.constants.O_APPEND |
          fs.constants.O_CREAT |
          fs.constants.O_NOFOLLOW |
          fs.constants.O_NONBLOCK,
        0o600,
      );
      try {
        fs.writeFileSync(fd, line + "\n");
      } finally {
        fs.closeSync(fd);
      }
      return true;
    } catch {
      return false;
    }
  };
}
