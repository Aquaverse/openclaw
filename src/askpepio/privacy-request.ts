import { readResponseWithLimit } from "../infra/http-body.js";

// The request contains a purpose-bound login proof. Neither response content,
// credentials, URLs nor exception messages belong in diagnostics.
export async function downloadPrivacy<T>(
  operation: "summary" | "ruleset",
  url: URL,
  user: string,
  proof: string,
  parse: (body: unknown) => T | undefined,
): Promise<T | null | undefined> {
  const start = Date.now();
  let status: number | undefined;
  const report = (reason: string, success = false) => {
    const message = `[AskPepio] privacy operation=${operation} upstreamStatus=${status ?? "none"} reason=${reason} durationMs=${Date.now() - start}`;
    if (success) {
      console.info(message);
    } else {
      console.warn(message);
    }
  };
  const signal = AbortSignal.timeout(5000);
  try {
    const response = await fetch(url, {
      headers: { Authorization: `Privacy ${user}:${proof}` },
      cache: "no-store",
      redirect: "error",
      signal,
    });
    status = response.status;
    // Only an authenticated legacy account receives 204. A missing route is not legacy.
    if (status === 204) {
      report("legacy", true);
      return null;
    }
    if (status !== 200) {
      await response.body?.cancel();
      report("http");
      return undefined;
    }
    const limit = operation === "summary" ? 16 * 1024 : 256 * 1024;
    const parsed = parse(
      JSON.parse((await readResponseWithLimit(response, limit)).toString("utf8")),
    );
    report(parsed ? "ready" : "invalid-response", Boolean(parsed));
    return parsed;
  } catch {
    report(signal.aborted ? "timeout" : status === undefined ? "network" : "invalid-response");
    return undefined;
  }
}
