import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { isRecord } from "@openclaw/normalization-core/record-coerce";
import type { CronEvent } from "../cron/types.js";
import { hasErrnoCode } from "../infra/errno.js";
import { VERSION } from "../version.js";
import { deviceId } from "./enterprise-login.js";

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
  const invalidSession = new Error("Session no longer authorized");
  const post = async (route: string, body: unknown, access?: string) => {
    const response = await fetch(new URL(route, accounts), {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(5000),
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
  let seq = 0;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const runs = new Map<string, Record<string, string>>();
  async function beat(revoked: (receipt?: string) => void) {
    try {
      if (stopped) {
        return;
      }
      if (!access || Date.now() >= renewAt) {
        const data: unknown = await (
          await post("/v1/auth/refresh", { refresh_token: refresh })
        ).json();
        if (!isRecord(data) || typeof data.access_token !== "string" || stopped) {
          return;
        }
        access = data.access_token;
        renewAt =
          typeof data.access_expires_at === "number"
            ? (data.access_expires_at - 60) * 1000
            : Infinity;
      }
      seq = Math.max(Date.now(), seq + 1);
      const reply: unknown = await (
        await post(
          "/v1/instances/heartbeat",
          {
            device_id: device,
            seq,
            machine: os.hostname().slice(0, 254),
            os: os.platform() + " " + os.release(),
            agent_version: VERSION,
            runtime: "ready",
          },
          access,
        )
      ).json();
      if (stopped || !isRecord(reply)) {
        return;
      }
      if (reply.state === "revoked") {
        stopped = true;
        revoked(typeof reply.logout_receipt === "string" ? reply.logout_receipt : undefined);
        return;
      }
      if (reply.state !== "active" || !runs.size) {
        return;
      }
      const batch = Array.from(runs.entries()).slice(0, 100);
      await post(
        "/v1/instances/task-runs",
        { device_id: device, runs: batch.map(([, row]) => row) },
        access,
      );
      for (const [id, row] of batch) {
        if (runs.get(id) === row) {
          runs.delete(id);
        }
      }
    } catch (error) {
      if (error === invalidSession && !stopped) {
        stopped = true;
        revoked();
        return;
      }
      console.warn("[AskPepio] Instance reporting unavailable.");
    } finally {
      if (!stopped) {
        timer = setTimeout(() => void beat(revoked), 60000).unref();
      }
    }
  }
  return {
    start(revoked: (receipt?: string) => void) {
      void beat(revoked);
    },
    stop() {
      stopped = true;
      clearTimeout(timer);
    },
    record(event: CronEvent) {
      if (stopped || !event.runAtMs || !["started", "finished"].includes(event.action)) {
        return;
      }
      const id = event.jobId + ":" + event.runAtMs;
      if (event.status === "skipped") {
        runs.delete(id);
        return;
      }
      const status = event.action === "started" ? "running" : event.status;
      if (!status) {
        return;
      }
      if (!runs.has(id) && runs.size >= 100) {
        console.warn("[AskPepio] Instance task report queue full.");
        return;
      }
      runs.set(id, {
        run_id: id,
        kind: "user_automation",
        started_at: new Date(event.runAtMs).toISOString(),
        status,
        ...(status === "running"
          ? {}
          : { ended_at: new Date(event.runAtMs + (event.durationMs ?? 0)).toISOString() }),
      });
    },
    async logout(receipt?: string) {
      stopped = true;
      clearTimeout(timer);
      await rm(file, { force: true });
      if (receipt) {
        await post("/v1/instances/logout-ack", { device_id: device, receipt });
      } else {
        await post("/v1/auth/logout", { refresh_token: refresh });
      }
    },
  };
}
