import { expect, it } from "vitest";
import { buildOutlookAuthorizationUrl } from "./oauth.js";

it("builds a Microsoft public-client PKCE authorization URL with mail scopes", () => {
  const url = new URL(
    buildOutlookAuthorizationUrl({
      clientId: "synthetic-client-id",
      redirectUri: "http://localhost:54321/",
      scopes: ["openid", "offline_access", "User.Read", "Mail.ReadWrite", "Mail.Send"],
      state: "state",
      verifier: "verifier",
    }),
  );

  expect(url.origin).toBe("https://login.microsoftonline.com");
  expect(url.pathname).toContain("/common/oauth2/v2.0/authorize");
  expect(url.searchParams.get("client_id")).toBe("synthetic-client-id");
  expect(url.searchParams.get("redirect_uri")).toBe("http://localhost:54321/");
  expect(url.searchParams.get("scope")).toContain("Mail.ReadWrite");
  expect(url.searchParams.get("scope")).toContain("Mail.Send");
  expect(url.searchParams.get("code_challenge_method")).toBe("S256");
  expect(url.searchParams.get("prompt")).toBe("select_account");
});
