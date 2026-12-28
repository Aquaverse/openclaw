import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, unlink, writeFile } from "node:fs/promises";
import {
  createServer,
  request as httpRequest,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import os from "node:os";
import path from "node:path";
import { text } from "node:stream/consumers";
import { expect, it, vi } from "vitest";

function responseCookie(response: IncomingMessage | Response): string {
  const header =
    response.headers instanceof Headers
      ? response.headers.get("set-cookie")
      : response.headers["set-cookie"]?.[0];
  const cookie = header?.split(";")[0];
  if (!cookie) {
    throw new Error("Missing expected workspace cookie");
  }
  return cookie;
}

it("admits only the verified desktop owner and invalidates the browser grant on account change", async () => {
  const state = await mkdtemp(path.join(os.tmpdir(), "askpepio-web-account-"));
  const directory = path.join(state, "desktop-account");
  const file = path.join(directory, "browser-owner");
  const owner = randomUUID();
  await mkdir(directory);
  vi.stubEnv("OPENCLAW_STATE_DIR", state);
  vi.stubEnv("ASK_PEPIO_ACCOUNTS_BASE_URL", "https://accounts.example.test");
  vi.stubEnv("OPENCLAW_INSTALLER_DEFAULT_AI_BASE_URL", "https://models.invalid/v1");
  const request = globalThis.fetch;
  let verified = randomUUID();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: URL) =>
      Response.json(
        url.pathname.endsWith("/code")
          ? { challenge_id: randomUUID(), organizations: [] }
          : {
              ap_user_id: verified,
              browser_refresh_token: "fixture",
              access_expires_at: Date.now() / 1000 + 60 * 86400,
              refresh_expires_at: null,
              access_refresh_left_days: 10,
            },
      ),
    ),
  );
  const {
    handleAskPepioBrowser,
    acceptsAskPepioBrowserUpgrade,
    onWorkspaceLogout,
    captureWorkspaceLogin,
  } = await import("./browser-login.js");
  const { serveControlUiIndexHtml } = await import("../gateway/control-ui-index.js");
  const server = createServer((req, res) => {
    void respond(req, res).catch(() => res.destroy());
  });
  async function respond(req: IncomingMessage, res: ServerResponse) {
    if (req.url === "/check-upgrade") {
      res.writeHead(acceptsAskPepioBrowserUpgrade(req, true) ? 200 : 401).end();
    } else if (
      !(await handleAskPepioBrowser(req, res, new URL(req.url ?? "/", "http://localhost").pathname))
    ) {
      if (req.url === "/chat/old-session") {
        await serveControlUiIndexHtml(req, res, "<html><body>account data</body></html>", req.url);
      } else {
        res.end("account data");
      }
    }
  }
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    if (!address || typeof address === "string") {
      throw new Error("Missing test port");
    }
    const origin = "http://127.0.0.1:" + address.port;
    const verify = () =>
      new Promise<IncomingMessage>((resolve, reject) => {
        const post = httpRequest(
          origin + "/__askpepio/login",
          {
            method: "POST",
            headers: { Origin: origin, "Content-Type": "application/x-www-form-urlencoded" },
          },
          (response) => {
            resolve(response);
          },
        );
        post.on("error", reject);
        post.end(
          new URLSearchParams({
            next: "/settings",
            challenge: randomUUID(),
            code: " 01\t2\u200b3\u00a045\r\n",
          }).toString(),
        );
      });
    const loginUrl = origin + "/__askpepio/login";
    const locked = await request(loginUrl);
    expect(locked.status).toBe(403);
    expect(await locked.text()).not.toContain("Send code");
    expect((await verify()).statusCode).toBe(403);
    expect(globalThis.fetch).not.toHaveBeenCalled();
    await writeFile(file, owner + "\n" + randomBytes(32).toString("hex") + "\nuser@example.org");
    expect(
      await (await request(origin + "/settings", { headers: { Accept: "text/html" } })).text(),
    ).toContain("Send code");
    expect((await request(loginUrl)).status).toBe(200);
    for (const [language, sent] of [
      ["en", "We sent a sign-in code"],
      ["zh-CN", "验证码已发送"],
    ] as const) {
      const response = await request(loginUrl, {
        method: "POST",
        headers: {
          Origin: origin,
          "Content-Type": "application/x-www-form-urlencoded",
          "Accept-Language": language,
        },
        body: new URLSearchParams({ email: "user@example.org" }),
      });
      expect(await response.text()).toContain(sent);
      expect(globalThis.fetch).toHaveBeenLastCalledWith(
        new URL("/v1/auth/code", "https://accounts.example.test"),
        expect.objectContaining({
          body: JSON.stringify({
            email: "user@example.org",
            language,
            organization_selection: "login",
          }),
        }),
      );
    }
    const choose = (ticket?: string) =>
      request(loginUrl, {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          email: "user@example.org",
          ...(ticket ? { organization_ticket: ticket } : {}),
        }),
      });
    for (const [locale, label, hint, deniedText] of [
      ["zh-CN", "请选择企业", "请选择要登录的企业，再输入验证码。", "请联系企业管理员"],
      [
        "en",
        "Choose an organization",
        "Choose your organization, then enter the code.",
        "contact your administrator",
      ],
    ]) {
      const url = loginUrl + "?lang=" + locale;
      const page = await (await request(url)).text();
      expect(page).toContain('action="/__askpepio/login?lang=' + locale + '"');
      const post = () =>
        request(url, {
          method: "POST",
          headers: { Origin: origin, "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ email: "user@example.org" }),
        });
      vi.mocked(globalThis.fetch).mockResolvedValueOnce(
        Response.json({
          challenge_id: randomUUID(),
          organizations: [
            { name: "Alpha", ticket: "a" },
            { name: "Beta", ticket: "b" },
          ],
        }),
      );
      const html = await (await post()).text();
      expect(html).toContain(label);
      expect(html).toContain(hint);
      vi.mocked(globalThis.fetch).mockResolvedValueOnce(new Response(null, { status: 403 }));
      expect(await (await post()).text()).toContain(deniedText);
    }
    vi.mocked(globalThis.fetch).mockResolvedValueOnce(
      Response.json({
        organizations: [
          { org_name: "Org <A>", org_id: "a", name: "Org <A>", ticket: "one" },
          { name: "Org B", ticket: "two" },
        ],
      }),
    );
    const initialCalls = vi.mocked(globalThis.fetch).mock.calls.length;
    const picker = await (await choose()).text();
    expect(globalThis.fetch).toHaveBeenCalledTimes(initialCalls + 1);
    expect(picker).toContain('option value="" disabled selected');
    expect(picker).toContain("Org &lt;A&gt;");
    expect(picker).not.toContain('<input name="code"');
    vi.mocked(globalThis.fetch).mockResolvedValueOnce(
      Response.json({
        challenge_id: randomUUID(),
        organizations: [{ org_id: "b", name: "Org B", org_name: "Org B" }],
      }),
    );
    const selected = await (await choose("two")).text();
    expect(selected).toContain('<input name="code"');
    expect(selected).toContain("Org B");
    expect(selected).not.toContain("<select");
    expect(globalThis.fetch).toHaveBeenCalledTimes(initialCalls + 2);
    expect(globalThis.fetch).toHaveBeenLastCalledWith(
      new URL("/v1/auth/code", "https://accounts.example.test"),
      expect.objectContaining({ body: expect.stringContaining('"organization_ticket":"two"') }),
    );
    vi.mocked(globalThis.fetch).mockResolvedValueOnce(
      Response.json({
        challenge_id: randomUUID(),
        organizations: [{ org_id: "solo", name: "Solo <Team>", org_name: "Solo <Team>" }],
      }),
    );
    const single = await (await choose()).text();
    expect(single).toContain("Solo &lt;Team&gt;");
    expect(single).not.toContain("<select");
    expect(single).toContain('<input name="code"');
    expect(globalThis.fetch).toHaveBeenCalledTimes(initialCalls + 3);
    expect(
      vi
        .mocked(globalThis.fetch)
        .mock.calls.some(([url]) =>
          (typeof url === "string" ? url : url instanceof URL ? url.href : url.url).endsWith(
            "/organizations",
          ),
        ),
    ).toBe(false);
    const challenge = randomUUID();
    vi.mocked(globalThis.fetch).mockResolvedValueOnce(
      Response.json({
        challenge_id: challenge,
        organizations: [
          { org_id: "a", name: "Alpha", ticket: "first" },
          { org_id: "b", name: "Beta", ticket: "second" },
        ],
      }),
    );
    const combined = await (await choose()).text();
    expect(combined).toContain('option value="" disabled selected');
    expect(combined).toContain('<input name="code"');
    expect(combined).toContain('value="second">Beta');
    expect(globalThis.fetch).toHaveBeenCalledTimes(initialCalls + 4);
    vi.mocked(globalThis.fetch).mockResolvedValueOnce(new Response(null, { status: 401 }));
    const retry = await request(loginUrl, {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ challenge, code: "000000", organization_ticket: "second" }),
    });
    expect(await retry.text()).toContain('name="organization_ticket" value="second"');
    expect(globalThis.fetch).toHaveBeenLastCalledWith(
      new URL("/v1/auth/browser/verify", "https://accounts.example.test"),
      expect.objectContaining({ body: expect.stringContaining('"organization_ticket":"second"') }),
    );
    expect(globalThis.fetch).toHaveBeenCalledTimes(initialCalls + 5);
    const legacyChallenge = randomUUID();
    vi.mocked(globalThis.fetch)
      .mockResolvedValueOnce(Response.json({ challenge_id: legacyChallenge }))
      .mockResolvedValueOnce(
        Response.json({ organizations: [{ name: "Old <Team>", ticket: "private-choice" }] }),
      );
    const legacy = await (await choose()).text();
    expect(legacy).toContain("Old &lt;Team&gt;");
    expect(legacy).toContain(legacyChallenge);
    expect(legacy).not.toContain("private-choice");
    vi.mocked(globalThis.fetch)
      .mockResolvedValueOnce(Response.json({ challenge_id: legacyChallenge }))
      .mockRejectedValueOnce(new Error("offline"));
    expect(await (await choose()).text()).toContain(legacyChallenge);
    const denied = await verify();
    expect(denied.statusCode).toBe(403);
    const denial = await text(denied);
    expect(denial).toContain("The email does not match");
    verified = owner;
    const admitted = await verify();
    expect(globalThis.fetch).toHaveBeenLastCalledWith(
      new URL("/v1/auth/browser/verify", "https://accounts.example.test"),
      expect.objectContaining({ body: expect.stringContaining('"code":"012345"') }),
    );
    expect(admitted.statusCode).toBe(303);
    const cookie = responseCookie(admitted);
    const headers = { origin, cookie };
    const originalTab = await request(origin + "/chat/old-session", { headers });
    expect(originalTab.headers.get("cache-control")).toContain("no-store");
    expect(await originalTab.text()).toContain('data-askpepio-account="true"');
    expect(await (await request(origin + "/settings", { headers })).text()).toBe("account data");
    expect((await request(origin + "/check-upgrade", { headers })).status).toBe(200);
    const now = Date.now();
    const clock = vi.spyOn(Date, "now");
    try {
      clock.mockReturnValue(now + 9 * 3600_000);
      expect((await request(origin + "/check-upgrade", { headers })).status).toBe(200);
      clock.mockReturnValue(now + 55 * 86400_000);
      const renewed = await request(origin + "/settings", { headers });
      expect(await renewed.text()).toBe("account data");
      expect(renewed.headers.get("set-cookie")).toContain("Max-Age=");
      expect(globalThis.fetch).toHaveBeenLastCalledWith(
        new URL("/v1/auth/browser/refresh", "https://accounts.example.test"),
        expect.objectContaining({ body: JSON.stringify({ refresh_token: "fixture" }) }),
      );
    } finally {
      clock.mockRestore();
    }
    const refresh = origin + "/__askpepio/models/refresh";
    const privacy = origin + "/__askpepio/privacy?agent_id=main";
    const policy = {
      scope: "attachments",
      policy_version: 4,
      preferences: { body_opt_in: false, attachment_opt_in: false },
      effective: { body: false, attachment: true },
      rules: {
        EMAIL: "replace",
        PHONE: "replace",
        PERSON: "replace",
        ID: "replace",
        CARD: "replace",
        ADDRESS: "replace",
        IP: "mask",
        ACCOUNT: "block",
        SECRET: "block",
        PUBLIC_KEY: "block",
        PRIVATE_KEY: "block",
        TERM: "off",
      },
      has_mandatory_keywords: true,
      has_block_rules: true,
    };
    vi.mocked(globalThis.fetch).mockResolvedValueOnce(
      Response.json({
        ...policy,
        effective: { ...policy.effective, private: "hidden" },
        keywords: ["hidden"],
      }),
    );
    const summary = await request(privacy, { headers: { cookie } });
    expect(summary.status).toBe(200);
    expect(summary.headers.get("cache-control")).toBe("no-store");
    expect(await summary.json()).toEqual(policy);
    for (const extra of [
      { ORGANIZATION: "replace" },
      { DATE_OF_BIRTH: "mask" },
      { ORGANIZATION: "block", DATE_OF_BIRTH: "off" },
    ]) {
      vi.mocked(globalThis.fetch).mockResolvedValueOnce(
        Response.json({ ...policy, rules: { ...policy.rules, ...extra } }),
      );
      const extended = await request(privacy, { headers: { cookie } });
      expect(extended.status).toBe(200);
      expect(await extended.json()).toEqual({ ...policy, additional_rules: extra });
    }
    const additional = { ORGANIZATION: "replace", DATE_OF_BIRTH: "mask" };
    const extensions = {
      WECHAT_ID: "off",
      US_BANK_NUMBER: "mask",
      US_DRIVER_LICENSE: "replace",
      US_SSN: "block",
      DE_TAX_ID: "mask",
      DE_SV_NUMBER: "replace",
      IBAN_CODE: "block",
      OTHER_IP: "off",
      FUTURE_ID_2: "block",
    };
    const complete = { ...policy, additional_rules: additional, extended_rules: extensions };
    for (const payload of [
      complete,
      { ...policy, rules: { ...policy.rules, ...additional, ...extensions } },
      { ...policy, additional_rules: { ...additional, ...extensions } },
    ]) {
      vi.mocked(globalThis.fetch).mockResolvedValueOnce(Response.json(payload));
      const response = await request(privacy, { headers: { cookie } });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual(complete);
    }
    expect(globalThis.fetch).toHaveBeenLastCalledWith(
      new URL("/v1/gateway/privacy?agent_id=main", "https://accounts.example.test"),
      expect.objectContaining({
        headers: {
          Authorization: `Privacy ${owner}:20c29c199d20c64719bb82465af7d9982b28cdc0d369c606c54f9008ac1dfd82`,
        },
        redirect: "error",
      }),
    );
    const beforePrivacy = vi.mocked(globalThis.fetch).mock.calls.length;
    const missingLogin = await request(privacy);
    expect(missingLogin.status).toBe(403);
    expect(missingLogin.headers.get("X-AskPepio-Login")).toBe("required");
    expect(
      (await request(privacy, { headers: { cookie, origin: "https://other.invalid" } })).status,
    ).toBe(403);
    expect((await request(privacy, { method: "POST", headers })).status).toBe(403);
    expect((await request(privacy + "&agent_id=other", { headers })).status).toBe(400);
    expect((await request(privacy + "%2Fother", { headers })).status).toBe(400);
    expect(globalThis.fetch).toHaveBeenCalledTimes(beforePrivacy);
    const ruleset = origin + "/__askpepio/privacy/ruleset?agent_id=main";
    expect((await request(ruleset)).status).toBe(403);
    expect(
      (await request(ruleset, { headers: { cookie, origin: "https://other.invalid" } })).status,
    ).toBe(403);
    expect((await request(ruleset + "&agent_id=other", { headers })).status).toBe(400);
    expect(globalThis.fetch).toHaveBeenCalledTimes(beforePrivacy);
    const clientRules = {
      schema_version: 1,
      policy_version: 4,
      categories: ["IP"],
      keywords: [{ term: "sample", match: "exact" }],
      identifiers: [{ prefix: "EX-", digits: 3 }],
    };
    vi.mocked(globalThis.fetch).mockResolvedValueOnce(Response.json(clientRules));
    const received = await request(ruleset, { headers: { cookie } });
    expect(received.headers.get("cache-control")).toBe("no-store");
    expect(await received.json()).toEqual(clientRules);
    expect(globalThis.fetch).toHaveBeenLastCalledWith(
      new URL("/v1/gateway/privacy/ruleset?agent_id=main", "https://accounts.example.test"),
      expect.objectContaining({ redirect: "error" }),
    );
    vi.mocked(globalThis.fetch).mockResolvedValueOnce(new Response(null, { status: 204 }));
    expect((await request(privacy, { headers })).status).toBe(204);
    const diagnostics = vi.spyOn(console, "warn").mockImplementation(() => {});
    for (const invalid of [
      new Response("hidden", { status: 404 }),
      Response.json({ ...policy, policy_version: 0 }),
      Response.json({ ...policy, scope: "all" }),
      Response.json({ ...policy, effective: { body: true, attachment: false } }),
      Response.json({ ...policy, rules: { EMAIL: "replace" } }),
      Response.json({ ...policy, rules: { ...policy.rules, "BAD.KEY": "off" } }),
      Response.json({ ...policy, extended_rules: { US_SSN: "unknown" } }),
      Response.json({ ...policy, extended_rules: { FUTURE_ID: false } }),
      Response.json({ ...policy, extended_rules: { EMAIL: "replace" } }),
      Response.json({
        ...complete,
        rules: { ...policy.rules, US_SSN: "off" },
      }),
      Response.json({ ...policy, rules: { ...policy.rules, DATE_OF_BIRTH: "unknown" } }),
      Response.json({
        ...policy,
        rules: { ...policy.rules, ORGANIZATION: "block" },
        additional_rules: { ORGANIZATION: "off" },
      }),
      Response.json({ ...policy, additional_rules: { EMAIL: "off" } }),
      Response.json({ ...policy, additional_rules: { ORGANIZATION: "unknown" } }),
    ]) {
      vi.mocked(globalThis.fetch).mockResolvedValueOnce(invalid);
      const unavailable = await request(privacy, { headers });
      expect(unavailable.status).toBe(503);
      expect(await unavailable.text()).toBe("");
    }
    const warnings = diagnostics.mock.calls.flat().join(" ");
    diagnostics.mockRestore();
    expect(warnings).toContain("upstreamStatus=404");
    expect(warnings).toContain("reason=invalid-response");
    expect(warnings).not.toMatch(/hidden|fixture|Privacy |example.test/);
    expect((await request(refresh, { method: "POST", headers })).status).toBe(204);
    expect(
      (
        await request(refresh, {
          method: "POST",
          headers: { cookie, origin: "https://other.invalid" },
        })
      ).status,
    ).toBe(403);
    expect((await request(refresh, { headers })).status).toBe(403);
    const browserLogout = origin + "/__askpepio/logout";
    expect(
      (await request(browserLogout, { headers, method: "HEAD" })).headers.get("X-AskPepio-Logout"),
    ).toBe("available");
    expect(
      (await request(browserLogout, { headers, method: "HEAD" })).headers.get("X-AskPepio-Email"),
    ).toBe("user%40example.org");
    expect((await request(browserLogout, { method: "HEAD" })).headers.has("X-AskPepio-Email")).toBe(
      false,
    );
    const confirmation = await request(browserLogout + "?lang=zh-CN", { headers });
    expect(await confirmation.text()).toContain("桌面应用和浏览器");
    const stopCron = vi.fn();
    const originalLogin = captureWorkspaceLogin();
    expect(originalLogin()).toBe(true);
    const unsubscribe = onWorkspaceLogout(stopCron);
    const browserSignedOut = await request(browserLogout, {
      method: "POST",
      headers: { ...headers, "content-type": "application/x-www-form-urlencoded" },
      redirect: "manual",
    });
    expect(browserSignedOut.status).toBe(200);
    expect(originalLogin()).toBe(false);
    expect(stopCron).toHaveBeenCalledOnce();
    unsubscribe();
    stopCron.mockClear();

    expect(browserSignedOut.headers.get("set-cookie")).toContain("Max-Age=0");
    expect(globalThis.fetch).toHaveBeenLastCalledWith(
      new URL("/v1/auth/browser/logout", "https://accounts.example.test"),
      expect.objectContaining({ body: JSON.stringify({ refresh_token: "fixture" }) }),
    );
    const marker = path.join(directory, "sign-in-required");
    expect(await readFile(marker, "utf8")).toBe("https://models.invalid/v1");
    await expect(readFile(file)).rejects.toMatchObject({ code: "ENOENT" });
    expect((await request(origin + "/check-upgrade", { headers })).status).toBe(401);
    await unlink(marker);
    const switchedOwner = randomUUID();
    const desktopSecret = randomBytes(32).toString("hex");
    await writeFile(file, switchedOwner + "\n" + desktopSecret);
    await vi.waitFor(async () =>
      expect((await request(origin + "/settings", { headers })).status).toBe(401),
    );
    expect((await request(origin + "/check-upgrade", { headers })).status).toBe(401);
    expect(originalLogin()).toBe(false);
    // Reload an old A tab after B signs in, including an old pending logout form.
    const oldTab = await request(origin + "/chat/old-session", {
      headers: { cookie, accept: "text/html", "accept-language": "en" },
    });
    expect(oldTab.headers.get("cache-control")).toBe("no-store");
    expect(await oldTab.text()).toContain("Send code");
    expect((await request(refresh, { method: "POST", headers })).status).toBe(403);
    const staleLogout = await request(browserLogout, {
      method: "POST",
      headers: { ...headers, "content-type": "application/x-www-form-urlencoded" },
    });
    expect(staleLogout.status).toBe(403);
    // The relaunched Mac app signs its first document request with B's current key.
    const instant = String(Math.floor(Date.now() / 1000));
    const mac = createHmac("sha256", desktopSecret)
      .update(origin + "\ndesktop:" + instant)
      .digest("hex");
    const document = await request(origin + "/", {
      headers: { accept: "text/html", cookie, "x-askpepio-desktop": instant + "." + mac },
    });
    expect(await document.text()).toBe("account data");
    const desktopCookie = responseCookie(document);
    const desktopHeaders = { cookie: desktopCookie };
    expect((await request(privacy, { headers: desktopHeaders })).status).toBe(403);
    const desktopProof = randomBytes(32).toString("hex");
    const bind = (accountOrigin: string, proof: string) =>
      writeFile(
        file,
        [
          switchedOwner,
          desktopSecret,
          "test@example.org",
          accountOrigin,
          "share",
          "models",
          proof,
        ].join("\n"),
      );
    await bind("https://other.invalid", desktopProof);
    expect((await request(privacy, { headers: desktopHeaders })).status).toBe(403);
    // A pre-privacy desktop record is rebound after background verification.
    await bind("https://accounts.example.test", "");
    const unbound = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect((await request(privacy, { headers: desktopHeaders })).status).toBe(403);
      expect(unbound).toHaveBeenCalledWith(expect.stringContaining("reason=missing-proof"));
    } finally {
      unbound.mockRestore();
    }
    await bind("https://accounts.example.test", desktopProof);
    const desktopPolicy = {
      ...policy,
      additional_rules: { ORGANIZATION: "replace", DATE_OF_BIRTH: "mask" },
    };
    vi.mocked(globalThis.fetch).mockResolvedValueOnce(Response.json(desktopPolicy));
    expect(await (await request(privacy, { headers: desktopHeaders })).json()).toEqual(
      desktopPolicy,
    );
    expect(globalThis.fetch).toHaveBeenLastCalledWith(
      new URL("/v1/gateway/privacy?agent_id=main", "https://accounts.example.test"),
      expect.objectContaining({
        headers: { Authorization: `Privacy ${switchedOwner}:${desktopProof}` },
      }),
    );
    // The WebView stays open through the workday and can sleep past the next renewal.
    const renewDesktop = (previous: string, from = origin, access?: string) => {
      const timestamp = String(Math.floor(Date.now() / 1000));
      const proof = createHmac("sha256", desktopSecret)
        .update(origin + "\ndesktop-renew:" + timestamp)
        .digest("hex");
      return request(origin + "/__askpepio/desktop-session", {
        method: "POST",
        headers: {
          origin: from,
          cookie: previous,
          "x-askpepio-desktop": timestamp + "." + proof,
          ...(access ? { "x-askpepio-desktop-access": access } : {}),
        },
      });
    };
    const started = Date.now();
    // Current native clients attest the account deadline independently of
    // older clients' eight-hour grants. Exercise both on the same Gateway.
    const desktopAccess = (expires: string) =>
      expires +
      "." +
      createHmac("sha256", desktopSecret)
        .update(origin + "\ndesktop:" + instant + ":" + expires)
        .digest("hex");
    const openDesktop = (access: string) =>
      request(origin + "/", {
        headers: {
          accept: "text/html",
          "x-askpepio-desktop": instant + "." + mac,
          "x-askpepio-desktop-access": access,
        },
      });
    const deadline = String(started + 24 * 3600_000);
    const longCookie = responseCookie(await openDesktop(desktopAccess(deadline)));
    const shortCookie = responseCookie(await openDesktop(desktopAccess(String(started + 60000))));
    const sessionCookieOnly = responseCookie(await openDesktop(desktopAccess("session")));
    const upgrade = async (token: string) =>
      (await request(origin + "/check-upgrade", { headers: { origin, cookie: token } })).status;
    for (const access of [
      desktopAccess(deadline).replace(deadline, "session"),
      desktopAccess("invalid"),
      desktopAccess("1"),
    ]) {
      expect((await openDesktop(access)).headers.has("set-cookie")).toBe(false);
    }
    const desktopClock = vi.spyOn(Date, "now");
    try {
      desktopClock.mockReturnValue(started + 60000);
      expect(await upgrade(shortCookie)).toBe(401);
      desktopClock.mockReturnValue(started + 7 * 3600_000);
      const unsigned = await request(origin + "/__askpepio/desktop-session", {
        method: "POST",
        headers: { origin, cookie: desktopCookie },
      });
      expect(unsigned.status).toBe(403);
      expect(unsigned.headers.has("set-cookie")).toBe(false);
      const proactive = await renewDesktop(desktopCookie);
      expect(proactive.status).toBe(204);
      const renewed = responseCookie(proactive);
      desktopClock.mockReturnValue(started + 9 * 3600_000);
      const models = (value: string) =>
        request(refresh, { method: "POST", headers: { origin, cookie: value } });
      expect((await models(desktopCookie)).status).toBe(403);
      expect((await models(renewed)).status).toBe(204);
      desktopClock.mockReturnValue(started + 20 * 3600_000);
      expect(await upgrade(longCookie)).toBe(200);
      expect(await upgrade(sessionCookieOnly)).toBe(200);
      desktopClock.mockReturnValue(Number(deadline));
      expect(await upgrade(longCookie)).toBe(401);
      const nextDeadline = String(Number(deadline) + 48 * 3600_000);
      const renewalTime = Math.floor(Date.now() / 1000);
      const renewalAccess =
        nextDeadline +
        "." +
        createHmac("sha256", desktopSecret)
          .update(origin + "\ndesktop-renew:" + renewalTime + ":" + nextDeadline)
          .digest("hex");
      expect((await renewDesktop(longCookie, origin, desktopAccess(nextDeadline))).status).toBe(
        403,
      );
      const updatedCookie = responseCookie(await renewDesktop(longCookie, origin, renewalAccess));
      desktopClock.mockReturnValue(Number(deadline) + 12 * 3600_000);
      expect(await upgrade(updatedCookie)).toBe(200);
      expect((await request(privacy, { headers: { cookie: renewed } })).status).toBe(403);
      expect((await renewDesktop(renewed, "https://other.invalid")).status).toBe(403);
      const awake = await renewDesktop(renewed);
      expect(awake.status).toBe(204);
      const resumed = responseCookie(awake);
      expect((await models(resumed)).status).toBe(204);
      vi.mocked(globalThis.fetch).mockResolvedValueOnce(Response.json(desktopPolicy));
      expect(await (await request(privacy, { headers: { cookie: resumed } })).json()).toEqual(
        desktopPolicy,
      );
      expect(
        (await request(origin + "/check-upgrade", { headers: { origin, cookie: resumed } })).status,
      ).toBe(200);
      await writeFile(marker, "");
      expect((await renewDesktop(resumed)).status).toBe(403);
      await unlink(marker);
      await writeFile(file, randomUUID() + "\n" + randomBytes(32).toString("hex"));
      expect((await renewDesktop(resumed)).status).toBe(403);
      expect(await upgrade(updatedCookie)).toBe(401);
      expect(await upgrade(sessionCookieOnly)).toBe(401);
      await bind("https://accounts.example.test", desktopProof);
    } finally {
      desktopClock.mockRestore();
    }
    vi.mocked(globalThis.fetch).mockImplementationOnce(async () => {
      await bind("https://accounts.example.test", randomBytes(32).toString("hex"));
      return Response.json(policy);
    });
    const rotated = await request(privacy, { headers: desktopHeaders });
    expect(rotated.status).toBe(403);
    expect(await rotated.text()).toBe("");
    vi.mocked(globalThis.fetch).mockImplementationOnce(async () => {
      await bind("https://accounts.example.test", randomBytes(32).toString("hex"));
      return Response.json(clientRules);
    });
    const stale = await request(ruleset, { headers: desktopHeaders });
    expect(stale.status).toBe(403);
    expect(await stale.text()).toBe("");
    expect(
      (await request(origin + "/check-upgrade", { headers: { origin, cookie: desktopCookie } }))
        .status,
    ).toBe(200);
    vi.stubEnv("OPENCLAW_PROFILE", "dev");
    vi.stubEnv("ASKPEPIO_DEV_WEB_MANAGED", "1");
    verified = switchedOwner;
    const newSession = await verify();
    const sessionCookie = responseCookie(newSession);
    const logoutUrl = origin + "/__askpepio/logout";
    const stop = vi.spyOn(process, "kill").mockReturnValue(true);
    const release = onWorkspaceLogout(stopCron);
    try {
      const capability = await request(logoutUrl, {
        method: "HEAD",
        headers: { cookie: sessionCookie },
      });
      expect(capability.headers.get("X-AskPepio-Logout")).toBe("available");
      expect((await request(logoutUrl, { method: "HEAD" })).headers.has("X-AskPepio-Logout")).toBe(
        false,
      );
      const page = await request(logoutUrl + "?lang=zh-CN", { headers: { cookie: sessionCookie } });
      expect(page.headers.get("content-language")).toBe("zh-CN");
      expect(await page.text()).toContain("退出并返回邮箱登录");
      const savedLanguage = responseCookie(page);
      const nextLogin = await request(loginUrl, {
        headers: { cookie: savedLanguage, "accept-language": "en-US" },
      });
      expect(await nextLogin.text()).toContain("发送验证码");

      expect(
        await (
          await request(logoutUrl, {
            headers: { cookie: sessionCookie, "accept-language": "en-US" },
          })
        ).text(),
      ).toContain("Sign out and return to sign-in");
      const post = (grant: string, from: string) =>
        request(logoutUrl, {
          method: "POST",
          headers: {
            cookie: grant,
            origin: from,
            "content-type": "application/x-www-form-urlencoded",
          },
        });
      expect((await post(sessionCookie, "https://other.example")).status).toBe(403);
      expect((await post("", origin)).status).toBe(403);
      expect(stop).not.toHaveBeenCalled();
      expect(stopCron).not.toHaveBeenCalled();
      const before = await readFile(file, "utf8");
      const signedOut = await post(sessionCookie, origin);
      expect(signedOut.headers.get("set-cookie")).toContain("Max-Age=0");
      expect(await signedOut.text()).toContain("Signing out of AskPepio");
      expect(stop).toHaveBeenCalledWith(process.pid, "SIGTERM");
      expect(stopCron).toHaveBeenCalledBefore(stop);
      const after = await readFile(file, "utf8");
      expect(after.split("\n")[0]).toBe(verified);
      expect(after).not.toBe(before);
      expect(
        (await request(origin + "/check-upgrade", { headers: { origin, cookie: sessionCookie } }))
          .status,
      ).toBe(401);
    } finally {
      stop.mockRestore();
      release();
    }
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await rm(state, { recursive: true, force: true });
  }
});
