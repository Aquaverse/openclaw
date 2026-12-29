import { readResponseWithLimit } from "openclaw/plugin-sdk/response-limit-runtime";
import { Type, type Static } from "typebox";
import { Value } from "typebox/value";
import { workspaceSession } from "./workspace-session.js";

const querySchema = Type.Object(
  {
    keyword: Type.Optional(Type.String({ maxLength: 100 })),
    offset: Type.Optional(Type.Integer({ minimum: 0, maximum: 2_147_483_647 })),
    limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200 })),
  },
  { additionalProperties: false },
);

const pageSchema = Type.Object({
  total: Type.Integer({ minimum: 0 }),
  items: Type.Array(
    Type.Object({
      name: Type.String(),
      email: Type.String({ minLength: 1 }),
      job_title: Type.String(),
      is_self: Type.Boolean(),
    }),
    { maxItems: 200 },
  ),
});

export type DirectoryPage =
  | {
      status: "ok";
      items: { name: string; email: string; jobTitle: string; isSelf: boolean }[];
      total: number;
    }
  | { status: "no-organization" | "sign-in" | "forbidden" | "unavailable" };

export function isDirectoryQuery(params: unknown): params is Static<typeof querySchema> {
  return Value.Check(querySchema, params);
}

// The authenticated Gateway owns the account request. No WebView cookie, model key,
// agent ID or privacy-policy lookup is needed to read the workspace's directory.
export async function readDirectory(query: Static<typeof querySchema>): Promise<DirectoryPage> {
  const session = workspaceSession("Directory");
  if (!session) {
    return { status: "sign-in" };
  }
  try {
    const response = await fetch(session.origin + "/v1/gateway/directory", {
      method: "POST",
      headers: { authorization: session.authorization, "Content-Type": "application/json" },
      body: JSON.stringify(query),
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    });
    if (response.status === 204) {
      return { status: "no-organization" };
    }
    if (response.status !== 200) {
      await response.body?.cancel();
      if (response.status === 401 || response.status === 403) {
        return { status: response.status === 401 ? "sign-in" : "forbidden" };
      }
      return { status: "unavailable" };
    }
    const page: unknown = JSON.parse(
      (await readResponseWithLimit(response, 1024 * 1024)).toString("utf8"),
    );
    const active = workspaceSession("Directory");
    if (
      active?.binding !== session.binding ||
      active.origin !== session.origin ||
      active.authorization !== session.authorization
    ) {
      return { status: "sign-in" };
    }
    if (!Value.Check(pageSchema, page) || page.items.length > (query.limit ?? 50)) {
      return { status: "unavailable" };
    }
    return {
      status: "ok",
      items: page.items.map(({ name, email, job_title, is_self }) => ({
        name,
        email,
        jobTitle: job_title,
        isSelf: is_self,
      })),
      total: page.total,
    };
  } catch {
    // Do not surface upstream errors, which can contain credentials or personal data.
    return { status: "unavailable" };
  }
}
