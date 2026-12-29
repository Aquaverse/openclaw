import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { isRecord } from "@openclaw/normalization-core/record-coerce";
import { hasErrnoCode } from "../infra/errno.js";
import { deviceId } from "./enterprise-login.js";
import {
  createInstanceReporter,
  invalidSession,
  type InstanceSnapshot,
} from "./instance-reporter.js";

// Dev only. Bind the credential to the existing browser-owner secret, which rotates
// at logout. Both files are local to this OS user. Never pass credentials in env.
export async function saveDevCredential(
  directory: string,
  secret: string,
  accounts: string,
  user: string,
  refresh: string,
) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(secret, "hex"), iv);
  cipher.setAAD(Buffer.from(accounts + "\n" + user));
  const ciphertext = Buffer.concat([cipher.update(refresh, "utf8"), cipher.final()]);
  const file = path.join(directory, "dev-session");
  const temp = file + "." + randomBytes(12).toString("hex");
  await writeFile(temp, Buffer.concat([iv, cipher.getAuthTag(), ciphertext]), {
    mode: 0o600,
    flag: "wx",
  });
  await rename(temp, file);
}

export async function openDevInstance(
  directory: string,
  accounts: string,
  owner: { id: string; secret: string },
  snapshot?: InstanceSnapshot,
  current?: () => boolean,
) {
  const file = path.join(directory, "dev-session");
  const bytes = await readFile(file).catch((error: unknown) => {
    if (!hasErrnoCode(error, "ENOENT")) {
      throw error;
    }
    return undefined;
  });
  if (!bytes) {
    return undefined;
  }
  const device = await deviceId(directory, false);
  if (!device || new URL(accounts).protocol !== "https:") {
    return undefined;
  }
  const cipher = createDecipheriv(
    "aes-256-gcm",
    Buffer.from(owner.secret, "hex"),
    bytes.subarray(0, 12),
  );
  cipher.setAAD(Buffer.from(accounts + "\n" + owner.id));
  cipher.setAuthTag(bytes.subarray(12, 28));
  const refresh = Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString(
    "utf8",
  );
  const post = async (
    route: string,
    body: unknown,
    access?: string,
    signal = AbortSignal.timeout(5000),
  ) => {
    const response = await fetch(new URL(route, accounts), {
      method: "POST",
      redirect: "error",
      signal,
      headers: {
        "Content-Type": "application/json",
        ...(access ? { Authorization: "Bearer " + access } : {}),
      },
      body: JSON.stringify(body),
    });
    if (response.status === 401 || response.status === 403) {
      throw invalidSession;
    }
    if (!response.ok) {
      throw new Error("Instance request failed");
    }
    return response;
  };
  let access: string | undefined;
  let renewAt = 0;
  const reporter = createInstanceReporter({
    device,
    current,
    snapshot,
    async request(route, body, signal) {
      if (route === "heartbeat" && (!access || Date.now() >= renewAt)) {
        const data: unknown = await (
          await post("/v1/auth/refresh", { refresh_token: refresh }, undefined, signal)
        ).json();
        if (!isRecord(data) || typeof data.access_token !== "string") {
          throw new Error("Missing session");
        }
        access = data.access_token;
        renewAt =
          typeof data.access_expires_at === "number"
            ? (data.access_expires_at - 60) * 1000
            : Infinity;
      }
      return post("/v1/instances/" + route, body, access, signal);
    },
  });
  return {
    ...reporter,
    async logout(receipt?: string) {
      reporter.stop();
      await rm(file, { force: true });
      if (receipt) {
        await post("/v1/instances/logout-ack", { device_id: device, receipt });
      } else {
        await post("/v1/auth/logout", { refresh_token: refresh });
      }
    },
  };
}
