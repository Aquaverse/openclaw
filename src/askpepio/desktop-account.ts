import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

// This small file contract also works for a launchd Gateway started before the desktop UI.
export async function requireDesktopModelLogin(baseUrl: string | undefined) {
  const stateDir = process.env.OPENCLAW_STATE_DIR;
  if (
    !baseUrl ||
    process.platform !== "darwin" ||
    !stateDir ||
    !/^\.askpepio(?:-ap-[a-f0-9-]+)?$/.test(path.basename(stateDir))
  ) {
    return;
  }
  const directory = path.join(stateDir, "desktop-account");
  let endpoint: string;
  try {
    endpoint = (await readFile(path.join(directory, "sign-in-required"), "utf8")).trim();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return;
    }
    throw error;
  }
  if (endpoint.replace(/\/+$/, "") !== baseUrl.replace(/\/+$/, "")) {
    return;
  }
  // Creation signals the native app. Repeated attempts share the outstanding notification.
  try {
    await writeFile(path.join(directory, "request-login"), "", { flag: "wx", mode: 0o600 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
      throw error;
    }
  }
  throw new Error("请先在 AskPepio 桌面端登录邮箱账号，然后重试托管模型请求。");
}
