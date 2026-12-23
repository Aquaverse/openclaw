import { randomBytes, randomUUID } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { readClientRuleset } from "./client-ruleset.js";

const accounts = "https://accounts.example.test";
const proof = () => randomBytes(32).toString("hex");
const bundle = {
  schema_version: 1,
  policy_version: 3,
  categories: ["PHONE"],
  keywords: [],
  identifiers: [],
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("coalesces only within a grant, origin, and agent and refreshes withdrawn rules", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const fetch = vi.fn(async () => Response.json(bundle));
  vi.stubGlobal("fetch", fetch);
  const user = randomUUID();
  const grant = proof();
  const read = () => readClientRuleset(accounts, user, grant, "main");
  expect(await Promise.all([read(), read()])).toEqual([bundle, bundle]);
  expect(fetch).toHaveBeenCalledTimes(1);
  await readClientRuleset(accounts, user, grant, "sales");
  await readClientRuleset(accounts, user, proof(), "main");
  await readClientRuleset("https://other.example.test", user, grant, "main");
  await readClientRuleset(accounts, randomUUID(), grant, "main");
  expect(fetch).toHaveBeenCalledTimes(5);
  vi.advanceTimersByTime(60_001);
  const withdrawn = { ...bundle, policy_version: 4, categories: [] };
  fetch.mockResolvedValueOnce(Response.json(withdrawn));
  expect(await read()).toEqual(withdrawn);
});

it("never returns an unvalidated response or caches a failed lookup", async () => {
  const user = randomUUID();
  const grant = proof();
  const lookup = (origin = accounts) => readClientRuleset(origin, user, grant, "main");
  const fetch = vi.fn(async () => Response.json(bundle));
  vi.stubGlobal("fetch", fetch);
  expect(await lookup("http://accounts.example.test")).toBeUndefined();
  expect(await lookup("https://user@accounts.example.test")).toBeUndefined();
  expect(fetch).not.toHaveBeenCalled();
  fetch.mockRejectedValueOnce(new Error("offline"));
  fetch.mockResolvedValueOnce(Response.json({ ...bundle, members: {} }));
  fetch.mockResolvedValueOnce(new Response("invalid"));
  fetch.mockResolvedValueOnce(new Response(null, { status: 403 }));
  for (let i = 0; i < 4; i++) {
    expect(await lookup()).toBeUndefined();
  }
  expect(await lookup()).toEqual(bundle);
  fetch.mockResolvedValueOnce(new Response(null, { status: 204 }));
  expect(await readClientRuleset(accounts, user, proof(), "main")).toBeNull();
});
