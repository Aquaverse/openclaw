import { createHash, randomUUID } from "node:crypto";
import { link, mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { isRecord } from "@openclaw/normalization-core/record-coerce";

const installationId = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;

export async function readOrCreateDeviceId(root: string): Promise<string> {
  const target = path.join(root, "device-id");
  const read = async () => {
    const id = (await readFile(target, "utf8")).trim();
    if (!installationId.test(id)) {
      throw new Error("Invalid AskPepio installation ID");
    }
    return id.toLowerCase();
  };
  try {
    return await read();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw error;
    }
  }
  await mkdir(root, { recursive: true, mode: 0o700 });
  const pending = path.join(root, ".device-id-" + randomUUID());
  await writeFile(pending, randomUUID(), { flag: "wx", mode: 0o600 });
  try {
    await link(pending, target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
      throw error;
    }
  } finally {
    await unlink(pending);
  }
  return read();
}

export async function verifyDeviceCode(
  accounts: URL,
  root: string,
  challenge: string,
  code: string,
  startup: boolean,
): Promise<Response> {
  const device = await readOrCreateDeviceId(root);
  let endpoint = startup ? "/v1/auth/login" : "/v1/auth/browser/verify";
  let body: Record<string, string | boolean> = {
    challenge_id: challenge,
    code,
    device_id: device,
    ...(startup ? { browser_session: true } : {}),
  };
  for (let attempt = 0; attempt < 30; attempt++) {
    const response = await fetch(new URL(endpoint, accounts), {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(15000),
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!startup || response.status !== 202) {
      return response;
    }
    const result: unknown = await response.json();
    if (!isRecord(result) || typeof result.claim !== "string" || !result.claim) {
      throw new Error("Invalid pending sign-in");
    }
    endpoint = "/v1/auth/login/result";
    body = { device_id: device, claim: result.claim };
    const delay = typeof result.retry_after_seconds === "number" ? result.retry_after_seconds : 2;
    await sleep(Math.max(1, Math.min(10, delay)) * 1000);
  }
  throw new Error("Device sign-in timed out");
}

export function validateDeviceCredential(login: Record<string, unknown>): void {
  // A legacy-mode server can register an instance without issuing a device key.
  if (login.key_id == null && login.binding_version == null && login.key_action == null) {
    return;
  }
  if (
    typeof login.instance_id !== "string" ||
    !installationId.test(login.instance_id) ||
    login.key_action !== "install" ||
    typeof login.binding_version !== "number" ||
    !Number.isSafeInteger(login.binding_version) ||
    login.binding_version < 1 ||
    typeof login.virtual_key !== "string" ||
    createHash("sha256").update(login.virtual_key).digest("hex") !== login.key_id
  ) {
    throw new Error("Invalid device credential");
  }
}
