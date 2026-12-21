import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { isRecord } from "@openclaw/normalization-core/record-coerce";
import { hasErrnoCode } from "../infra/errno.js";

export async function deviceId(directory: string, create: boolean) {
  const file = path.join(directory, "device-id");
  if (create) {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await writeFile(file, randomUUID(), { flag: "wx", mode: 0o600 }).catch((error: unknown) => {
      if (!hasErrnoCode(error, "EEXIST")) {
        throw error;
      }
    });
  }
  const id = await readFile(file, "utf8").catch((error: unknown) => {
    if (!create && hasErrnoCode(error, "ENOENT")) {
      return undefined;
    }
    throw error;
  });
  if (
    id !== undefined &&
    !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(id)
  ) {
    throw new Error("Invalid installation identifier");
  }
  return id;
}

export async function finishLogin(accounts: URL, device: string, first: Response) {
  const signal = AbortSignal.timeout(90000);
  let response = first;
  while (response.status === 202) {
    const pending: unknown = await response.json();
    if (!isRecord(pending) || typeof pending.claim !== "string" || !pending.claim) {
      throw new Error("Invalid pending sign-in");
    }
    const delay = typeof pending.retry_after_seconds === "number" ? pending.retry_after_seconds : 2;
    await sleep(Math.min(10, Math.max(1, delay)) * 1000, undefined, { signal });
    response = await fetch(new URL("/v1/auth/login/result", accounts), {
      method: "POST",
      redirect: "error",
      signal,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ claim: pending.claim, device_id: device }),
    });
  }
  return response;
}

export const invisibleCodeCharacters = /[\s\p{Default_Ignorable_Code_Point}\p{Cf}\p{Cc}]/gu;
export async function submitLogin(
  accounts: URL,
  fields: URLSearchParams,
  lang: string,
  directory: string,
  startup: boolean,
) {
  const challenge = fields.get("challenge");
  if (accounts.protocol !== "https:") {
    throw new Error("Invalid accounts origin");
  }
  const device = challenge ? await deviceId(directory, startup) : undefined;
  let response = await fetch(
    new URL(
      challenge ? (startup ? "/v1/auth/login" : "/v1/auth/browser/verify") : "/v1/auth/code",
      accounts,
    ),
    {
      method: "POST",
      redirect: "error",
      // The first device login may provision the Virtual Key before returning a claim.
      signal: AbortSignal.timeout(startup && challenge ? 90000 : 15000),
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(
        challenge
          ? {
              challenge_id: challenge,
              organization_ticket: fields.get("organization_ticket") || undefined,
              device_id: device,
              code: fields.get("code")?.replace(invisibleCodeCharacters, ""),
              ...(startup ? { browser_session: true } : {}),
            }
          : {
              email: fields.get("email"),
              language: lang,
              organization_selection: "login",
              organization_ticket: fields.get("organization_ticket") ?? undefined,
            },
      ),
    },
  );
  if (startup && device && response.status === 202) {
    response = await finishLogin(accounts, device, response);
  }
  return response;
}

// Older services return only a challenge. A discovery ticket is not a login ticket.
export async function issuedOrganizations(
  accounts: URL,
  fields: URLSearchParams,
  organizations: unknown,
) {
  if (organizations !== undefined || fields.has("organization_ticket")) {
    return organizations;
  }
  try {
    const response = await fetch(new URL("/v1/auth/organizations", accounts), {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(3000),
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: fields.get("email") }),
    });
    const result: unknown = response.ok ? await response.json() : undefined;
    if (
      isRecord(result) &&
      Array.isArray(result.organizations) &&
      result.organizations.length === 1
    ) {
      const row: unknown = result.organizations[0];
      if (isRecord(row) && typeof row.name === "string") {
        return [{ name: row.name, org_id: row.org_id }];
      }
    }
  } catch {
    // The emailed code remains usable even if discovery is unavailable.
  }
  return undefined;
}
