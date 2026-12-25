import { describe, expect, it } from "vitest";
import {
  type ClientRuleset,
  createClientBlockMatcher,
  matchesClientBlock,
  parseClientRuleset,
} from "./askpepio-client-rules.js";

const empty: ClientRuleset = {
  schema_version: 1,
  policy_version: 2,
  categories: [],
  keywords: [],
  identifiers: [],
};

describe("AskPepio client block rules", () => {
  it("collects categories and enterprise rules for the same input", () => {
    const match = createClientBlockMatcher({
      ...empty,
      categories: ["EMAIL", "ACCOUNT"],
      keywords: [{ match: "exact", term: "demo" }],
    });
    expect(match("登录账号：demo demo@example.org")).toEqual(["EMAIL", "ACCOUNT", "TERM"]);
  });

  it("accepts only bounded, supported data and rejects the entire invalid package", () => {
    const term = { term: "🪐".repeat(80), match: "exact" };
    const raw = { ...empty, categories: ["EMAIL"], keywords: [term] };
    expect(parseClientRuleset(raw)).toEqual(raw);
    for (const invalid of [
      { schema_version: 2 },
      { policy_version: 0 },
      { categories: ["PHONE", "PERSON"] },
      { categories: ["ID", "ID"] },
      { keywords: [term, { term: "a", match: "regex" }] },
      { keywords: [{ ...term, term: term.term + "!" }] },
      { keywords: [{ ...term, term: " \t\u200b" }] },
      { keywords: [{ ...term, action: "replace" }] },
      { keywords: Array.from({ length: 201 }, (_, i) => ({ ...term, term: String(i) })) },
      { identifiers: [{ prefix: "AB.*", digits: 7 }] },
      { identifiers: [{ prefix: "EMP-", digits: 33 }] },
      { members: {} },
    ]) {
      expect(parseClientRuleset({ ...raw, ...invalid })).toBeUndefined();
    }
  });

  it("does not infer other credentials or categories from one distributed rule", () => {
    const marker = "-".repeat(5);
    const cases: [ClientRuleset["categories"][number], string, string][] = [
      ["ACCOUNT", "用户名是“测试”", "请填写用户名"],
      ["PUBLIC_KEY", "公钥：<sample>", "私钥：<sample>"],
      ["PRIVATE_KEY", marker + "BEGIN RSA PRIVATE KEY" + marker, "公钥：<sample>"],
      ["SECRET", JSON.stringify({ password: "<sample>" }), "账号为测试"],
      ["SECRET", "sk-" + "z".repeat(20), '{"password":{"type":"string"}}'],
      ["ID", "证件 110101199001011234", "110101199099991234"],
      ["CARD", "卡号 4111-1111-1111-1111", "证件 110101199001011234"],
      ["PHONE", "手机 +86 138 0000 1111", "12345678900000000"],
      ["EMAIL", "请联系qa+test@example.org", "qa+test@"],
      ["IP", "bad 10.0.0.256 and host 172.31.0.255.", "172.32.1.2 192.168.00.1 10.0.0.1.2"],
    ];
    for (const [category, positive, negative] of cases) {
      const rules = { ...empty, categories: [category] };
      expect(matchesClientBlock(empty, positive)).toBe(false);
      expect(matchesClientBlock(rules, positive)).toBe(true);
      expect(matchesClientBlock(rules, negative)).toBe(false);
    }
  });

  it("uses literal exact terms and preserves the gateway's short-code boundaries", () => {
    const rules: ClientRuleset = {
      ...empty,
      keywords: [
        { term: "HR", match: "standard" },
        { term: "Straße", match: "standard" },
        { term: "星辰计划", match: "standard" },
        { term: "[A]+", match: "exact" },
      ],
    };
    for (const text of ["请转给Ｈ Ｒ。", "xHR HR team", "STRASSE", "星\t辰\u200b计划", "[A]+"]) {
      expect(matchesClientBlock(rules, text)).toBe(true);
    }
    for (const text of ["through", "HR2", "xH R", "[a]+", "AAAA", "星辰\n计划"]) {
      expect(matchesClientBlock(rules, text)).toBe(false);
    }
  });

  it("requires the original case and the exact number of ASCII digits after the prefix", () => {
    const rules = { ...empty, identifiers: [{ prefix: "Emp-", digits: 3 }] };
    expect(matchesClientBlock(rules, "Emp-1234 abcEmp-123!")).toBe(true);
    for (const text of ["emp-123", "Emp-12", "Emp-１２３", "Emp-1234"]) {
      expect(matchesClientBlock(rules, text)).toBe(false);
    }
  });
});
