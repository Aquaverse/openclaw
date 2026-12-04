import { guardedGoogleJson } from "./oauth.js";

const DRIVE_API_ROOT = "https://www.googleapis.com/drive/v3";

export async function driveApiJson<T>(params: {
  accessToken: string;
  path: string;
  auditContext: string;
  method?: "GET" | "POST" | "PATCH" | "DELETE";
  body?: Record<string, unknown>;
}): Promise<T> {
  return await guardedGoogleJson<T>({
    url: `${DRIVE_API_ROOT}/${params.path}`,
    hostname: "www.googleapis.com",
    auditContext: params.auditContext,
    serviceLabel: "Google Drive",
    init: {
      method: params.method ?? "GET",
      headers: {
        Authorization: `Bearer ${params.accessToken}`,
        Accept: "application/json",
        ...(params.body ? { "Content-Type": "application/json" } : {}),
      },
      ...(params.body ? { body: JSON.stringify(params.body) } : {}),
    },
  });
}
