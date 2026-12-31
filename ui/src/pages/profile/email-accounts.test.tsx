/* @vitest-environment jsdom */
import { expect, it, onTestFinished, vi } from "vitest";
import type { GatewayBrowserClient } from "../../api/gateway.ts";
import { i18n } from "../../i18n/index.ts";
import { registerProfileEnglish } from "../../i18n/locales/en-profile.ts";
import { currentConfigObject } from "../../lib/config/config-state-model.ts";
import { gatewayHelloForMethods } from "../../test-helpers/gateway-methods.ts";
import { mountSolid } from "../../test-helpers/mount-solid.ts";
import { createSolidApplicationContextProvider } from "../../test-helpers/solid-application-context.tsx";
import { waitForSolid, flush } from "../../test-helpers/solid-settle.ts";
import { draftFromAccount } from "./email-account-draft.ts";
import { EmailAccounts } from "./email-accounts.tsx";
import { createConnectedContext } from "./profile-page.test-support.tsx";

registerProfileEnglish();

function setInput(element: HTMLInputElement, value: string) {
  element.value = value;
  element.dispatchEvent(new Event("input", { bubbles: true }));
}

it("tests both mail protocols before storing the password and account config", async () => {
  let testAttempts = 0;
  let repeat: Promise<void> | undefined;
  const request = vi.fn(async (method: string) => {
    if (method === "email.testConnection") {
      testAttempts += 1;
      if (repeat) {
        await repeat;
      }
      if (testAttempts === 1) {
        throw new Error(
          "IMAP connection to mail.example.com:993 failed: [AUTHENTICATIONFAILED] Invalid username or password",
        );
      }
      return { imap: "ok", smtp: "ok" };
    }
    if (method === "secrets.store.set" || method === "secrets.store.delete") {
      return { ok: true };
    }
    throw new Error(`unexpected method: ${method}`);
  });
  const harness = createConnectedContext(request as GatewayBrowserClient["request"]);
  harness.emitHello(
    gatewayHelloForMethods(
      ["config.get", "config.patch", "email.testConnection", "secrets.store.set"],
      ["operator.admin"],
    ),
  );
  let built: unknown;
  const patchFromSnapshot = vi.fn(async (build) => {
    built = build({ plugins: { entries: { imap: { config: { accounts: {} } } } } });
    return true;
  });
  Object.assign(harness.context.runtimeConfig, {
    canPatch: true,
    state: {
      configForm: null,
      configSnapshot: { sourceConfig: { plugins: { entries: {} } } },
    },
    patchFromSnapshot,
  });
  expect(currentConfigObject(harness.context.runtimeConfig.state as never)).not.toBeNull();
  const provider = createSolidApplicationContextProvider(harness.context);
  const view = mountSolid(() => <EmailAccounts saveSentCopyLabel="Save to Sent folder" />, {
    wrapper: provider.wrapper,
  });
  try {
    const add = [...view.container.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "Add email",
    );
    expect(add).toBeDefined();
    add!.click();
    await waitForSolid(() =>
      expect(view.container.querySelector<HTMLInputElement>('input[type="email"]')).not.toBeNull(),
    );
    const saveToSent = view.container.querySelector<HTMLInputElement>('[role="switch"]');
    expect(saveToSent?.checked).toBe(true);
    expect(saveToSent?.getAttribute("aria-label")).toBe("Save to Sent folder");
    const email = view.container.querySelector<HTMLInputElement>('input[type="email"]')!;
    const password = view.container.querySelector<HTMLInputElement>('input[type="password"]')!;
    setInput(email, "person@example.com");
    await waitForSolid(() => expect(email.value).toBe("person@example.com"));
    setInput(password, "fixture-password");
    await waitForSolid(() => expect(password.value).toBe("fixture-password"));
    const reveal = view.container.querySelector<HTMLButtonElement>(".oc-sensitive-toggle")!;
    expect(reveal.getAttribute("aria-pressed")).toBe("false");
    reveal.click();
    await waitForSolid(() =>
      expect(
        view.container.querySelector<HTMLInputElement>("#email-account-password"),
      ).toMatchObject({ type: "text", value: "fixture-password" }),
    );
    const test = [...view.container.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "Test connection",
    );
    const inputs = view.container.querySelectorAll<HTMLInputElement>(
      ".email-account-form input.settings-input",
    );
    const [, user, host, port, smtp, smtpPort, from] = Array.from(inputs);
    const advanced = view.container.querySelector("details")!;
    expect(advanced.open).toBe(false);
    expect(from!.value).toBe("person@example.com");
    advanced.querySelector("summary")!.click();
    expect(advanced.open).toBe(true);
    const fill = (field: HTMLInputElement, value: string) => {
      setInput(field, value);
      flush();
    };
    expect(user!.value).toBe("person");
    expect(user!.labels?.[0]?.textContent).toBe("Username");
    expect(user!.getAttribute("aria-describedby")).toBe("email-account-user-hint");
    expect(user!.getAttribute("autocapitalize")).toBe("none");
    expect(user!.getAttribute("autocorrect")).toBe("off");
    expect(user!.getAttribute("spellcheck")).toBe("false");
    fill(email, "person@gmail.com");
    expect(user!.value).toBe("person@gmail.com");
    expect(host!.value).toBe("imap.gmail.com");
    expect(smtp!.value).toBe("smtp.gmail.com");
    expect(view.container.textContent).toContain("app password");
    fill(email, "Second@example.invalid");
    expect(user!.value).toBe("Second");
    fill(user!, "");
    fill(email, "third@example.invalid");
    expect(user!.value).toBe("");
    expect(view.container.textContent).toContain("alex or alex@example.com");
    fill(user!, "custom");
    fill(email, "qa@example.invalid");
    expect(user!.value).toBe("custom");
    expect(from!.value).toBe("qa@example.invalid");
    fill(from!, "sender@example.invalid");
    fill(host!, "mail.example.invalid");
    fill(smtp!, "smtp.example.invalid");
    fill(port!, "999");
    const security = view.container.querySelector("select")!;
    fill(smtpPort!, "465");
    expect(security.value).toBe("tls");
    fill(smtpPort!, "587");
    expect(security.value).toBe("starttls");
    security.value = "tls";
    security.dispatchEvent(new Event("change", { bubbles: true }));
    flush();
    fill(smtpPort!, "588");
    expect(security.value).toBe("tls");
    fill(email, "changed@example.invalid");
    expect(
      Array.from(inputs)
        .slice(1, 7)
        .map((field) => field.value),
    ).toEqual([
      "custom",
      "mail.example.invalid",
      "999",
      "smtp.example.invalid",
      "588",
      "sender@example.invalid",
    ]);
    fill(port!, "993");
    fill(smtpPort!, "587");
    fill(email, "qa@example.invalid");
    for (const [field, values] of [
      [email, ["bad@@example.invalid"]],
      [from!, ["bad@@example.invalid", "qa@", "@example.invalid", "qa test@example.invalid"]],
      [host!, ["https://mail.example.invalid:993", "bad host.invalid"]],
    ] as const) {
      const valid = field.value;
      for (const value of values) {
        fill(field, value);
        test!.click();
        await waitForSolid(() => expect(field.getAttribute("aria-invalid"), value).toBe("true"));
        expect(testAttempts).toBe(0);
        fill(field, valid);
        expect(view.container.querySelector("[role=alert]")).toBeNull();
      }
    }
    test!.click();
    await waitForSolid(() =>
      expect(view.container.textContent).toContain("Check the login name format"),
    );
    expect(testAttempts).toBe(1);
    expect(request).toHaveBeenCalledWith(
      "email.testConnection",
      {
        protocol: "imap",
        account: expect.objectContaining({
          email: "qa@example.invalid",
          from: "sender@example.invalid",
          host: "mail.example.invalid",
          port: 993,
        }),
      },
      expect.objectContaining({ signal: expect.anything() }),
    );
    for (const [field, value] of [
      [email, "person@example.com"],
      [user!, "person"],
      [from!, "person@example.com"],
      [host!, "mail.example.com"],
      [smtp!, "mail.example.com"],
    ] as const) {
      fill(field, value);
    }
    test!.click();
    await waitForSolid(() => expect(view.container.textContent).toContain("connections succeeded"));
    for (const fail of [false, true]) {
      const pending = Promise.withResolvers<void>();
      repeat = pending.promise;
      test!.click();
      await waitForSolid(() => expect(test!.textContent).toContain("Testing"));
      expect(test!.disabled).toBe(true);
      expect(view.container.textContent).not.toContain("connections succeeded");
      if (fail) {
        pending.reject(new Error("Server timed out"));
      } else {
        pending.resolve();
      }
      await waitForSolid(() =>
        expect(view.container.textContent).toContain(
          fail ? "Connection timed out" : "connections succeeded",
        ),
      );
      expect(test!.disabled).toBe(false);
    }
    expect(view.container.textContent).not.toContain("connections succeeded");
    repeat = undefined;
    test!.click();
    await waitForSolid(() => expect(view.container.textContent).toContain("connections succeeded"));
    const save = [...view.container.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "Save",
    );
    expect(save).toMatchObject({ disabled: false });
    save!.click();
    await waitForSolid(() => expect(patchFromSnapshot).toHaveBeenCalledOnce());
    const raw = (built as { options: { raw: Record<string, unknown> } }).options.raw as {
      plugins: {
        entries: { imap: { enabled: boolean; config: { accounts: Record<string, unknown> } } };
      };
    };
    const entries = Object.entries(raw.plugins.entries.imap.config.accounts);
    expect(entries).toHaveLength(1);
    expect(entries[0]?.[0]).toMatch(/^mail_/u);
    expect(entries[0]?.[1]).toMatchObject({
      email: "person@example.com",
      host: "mail.example.com",
      user: "person",
      saveSentCopy: true,
      smtp: { host: "mail.example.com", port: 587, security: "starttls" },
      password: expect.objectContaining({ source: "store", provider: "default" }),
    });
    expect(request).toHaveBeenCalledWith(
      "secrets.store.set",
      expect.objectContaining({
        name: expect.stringMatching(/^OPENCLAW_EMAIL_[A-F0-9]{32}$/u),
        value: "fixture-password",
      }),
    );
    const savedAccount = entries[0]![1] as { password: { id: string } };
    expect(savedAccount.password.id).toMatch(/^OPENCLAW_EMAIL_[A-F0-9]{32}$/u);
    expect(request.mock.calls.map(([method]) => method)).toEqual([
      ...Array(5).fill("email.testConnection"),
      "secrets.store.set",
    ]);
  } finally {
    view.unmount();
  }
});

it("matches legacy sender defaults without treating a short login as an email address", () => {
  for (const account of [{ user: "old@example.com" }, { from: "old@example.com", user: "old" }]) {
    expect(draftFromAccount("work", account)).toMatchObject({
      email: "old@example.com",
      from: "old@example.com",
    });
  }
  expect(draftFromAccount("work", { user: "old" }).from).toBe("");
});

it.each([undefined, "person@example.com", "alias@example.com"])(
  "preserves saved credentials and sender %s on edit",
  async (sender) => {
    const request = vi.fn(async (method: string) => {
      if (method === "email.testConnection") {
        return { imap: "ok", smtp: "ok" };
      }
      throw new Error(`unexpected method: ${method}`);
    });
    const harness = createConnectedContext(request as GatewayBrowserClient["request"]);
    harness.emitHello(
      gatewayHelloForMethods(
        ["config.get", "config.patch", "email.testConnection", "secrets.store.set"],
        ["operator.admin"],
      ),
    );
    const passwordRef = {
      source: "store",
      provider: "default",
      id: "OPENCLAW_EMAIL_EXISTING",
    };
    let built: unknown;
    const patchFromSnapshot = vi.fn(async (build) => {
      built = build();
      return true;
    });
    Object.assign(harness.context.runtimeConfig, {
      canPatch: true,
      patchFromSnapshot,
      state: {
        configForm: null,
        configSnapshot: {
          sourceConfig: {
            plugins: {
              entries: {
                imap: {
                  config: {
                    accounts: {
                      work: {
                        email: "person@example.com",
                        from: sender,
                        host: "imap.example.com",
                        port: 993,
                        secure: true,
                        user: "person",
                        password: passwordRef,
                        smtp: { host: "smtp.example.com", port: 587, security: "starttls" },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });
    const provider = createSolidApplicationContextProvider(harness.context);
    const view = mountSolid(() => <EmailAccounts />, { wrapper: provider.wrapper });
    try {
      const edit = await waitForSolid(() => {
        const button = [...view.container.querySelectorAll("button")].find(
          (candidate) => candidate.textContent?.trim() === "Edit",
        );
        expect(button).toBeDefined();
        return button!;
      });
      edit.click();
      const password = await waitForSolid(() => {
        const input = view.container.querySelector<HTMLInputElement>("#email-account-password");
        expect(input?.value).not.toBe("");
        return input!;
      });
      expect(password.type).toBe("password");
      const advanced = view.container.querySelector("details")!;
      expect(advanced.open).toBe(sender === "alias@example.com");
      const expectedSender = sender ?? "person@example.com";
      expect(advanced.querySelector("input")!.value).toBe(expectedSender);
      advanced.open = false;
      const test = [...view.container.querySelectorAll("button")].find(
        (button) => button.textContent?.trim() === "Test connection",
      );
      test!.click();
      await waitForSolid(() =>
        expect(view.container.textContent).toContain("connections succeeded"),
      );
      expect(request).toHaveBeenCalledWith(
        "email.testConnection",
        {
          protocol: "imap",
          accountId: "work",
          account: expect.objectContaining({ password: passwordRef, from: expectedSender }),
        },
        expect.objectContaining({ signal: expect.anything() }),
      );
      const save = [...view.container.querySelectorAll("button")].find(
        (button) => button.textContent?.trim() === "Save",
      );
      save!.click();
      await waitForSolid(() => expect(patchFromSnapshot).toHaveBeenCalledOnce());
      expect(built).toMatchObject({
        options: {
          raw: {
            plugins: {
              entries: {
                imap: {
                  config: { accounts: { work: { password: passwordRef, from: expectedSender } } },
                },
              },
            },
          },
        },
      });
      expect(request).toHaveBeenCalledTimes(1);
    } finally {
      view.unmount();
    }
  },
);

it("loads the Simplified Chinese email account copy", async () => {
  onTestFinished(() => i18n.setLocale("en"));
  await i18n.setLocale("zh-CN");

  const harness = createConnectedContext(vi.fn());
  harness.emitHello(
    gatewayHelloForMethods(
      ["config.get", "config.patch", "email.testConnection", "secrets.store.set"],
      ["operator.admin"],
    ),
  );
  const provider = createSolidApplicationContextProvider(harness.context);
  for (const initialAction of [undefined, undefined, "add"] as const) {
    const view = mountSolid(() => <EmailAccounts initialAction={initialAction} />, {
      wrapper: provider.wrapper,
    });
    try {
      await waitForSolid(() => expect(view.container.textContent).toContain("定时任务"));
      if (initialAction) {
        const cancel = [...view.container.querySelectorAll("button")].find(
          (button) => button.textContent?.trim() === "取消",
        );
        expect(cancel).toBeDefined();
        cancel!.click();
        flush();
      }
      expect(view.container.textContent).not.toContain("profilePage.email.");
    } finally {
      view.unmount();
    }
  }
  expect(i18n.t("profilePage.email.description")).toContain("定时任务");
  expect(i18n.t("profilePage.email.title")).toBe("邮箱账户");
  expect(i18n.t("profilePage.email.testPassed")).toBe("IMAP 和 SMTP 连接成功。");
  expect(i18n.t("profilePage.email.saveFailed")).toBe("无法保存邮箱账户。");
  expect(i18n.t("profilePage.email.saveSentCopy")).toBe("在已发送中保存副本");
});

it("isolates retries, localizes connection errors and reports each protocol", async () => {
  onTestFinished(() => i18n.setLocale("en"));
  await i18n.setLocale("zh-CN");
  const stale = Promise.withResolvers<unknown>();
  const smtp = Promise.withResolvers<unknown>();
  const request = vi.fn().mockReturnValueOnce(stale.promise);
  const harness = createConnectedContext(request);
  harness.emitHello(
    gatewayHelloForMethods(
      ["email.testConnection", "config.get", "config.patch", "secrets.store.set"],
      ["operator.admin"],
    ),
  );
  const provider = createSolidApplicationContextProvider(harness.context);
  const view = mountSolid(() => <EmailAccounts initialAction="add" />, {
    wrapper: provider.wrapper,
  });
  onTestFinished(() => view.unmount());
  const form = view.container.querySelector(".email-account-form")!;
  const [cancel, test, save] = form.querySelectorAll<HTMLButtonElement>(
    ".email-account-form__actions button",
  );
  setInput(form.querySelector<HTMLInputElement>("input[type=email]")!, "qa@example.invalid");
  flush();
  setInput(
    form.querySelector<HTMLInputElement>("input[autocomplete=username]")!,
    "qa@example.invalid",
  );
  flush();
  setInput(form.querySelector<HTMLInputElement>("input[type=password]")!, "fixture");
  flush();
  test!.click();
  flush();
  expect(request).toHaveBeenCalledWith(
    "email.testConnection",
    expect.objectContaining({ account: expect.objectContaining({ user: "qa@example.invalid" }) }),
    expect.anything(),
  );
  expect(cancel!.disabled).toBe(false);
  cancel!.click();
  flush();
  expect(test!.disabled).toBe(false);
  for (const [code, hint] of [
    ["Command failed", "登录名"],
    ["535 authentication failed fixture", "登录用户名格式"],
    ["ENOTFOUND", "主机名"],
    ["ECONNREFUSED", "端口"],
    ["DEPTH_ZERO_SELF_SIGNED_CERT", "证书不受信任"],
    ["ETIMEDOUT", "超时"],
    ["EPROXY", "代理"],
    ["ETIMEOUT", "超时"],
    ["ETLS", "证书"],
    ["ESOCKET", "代理"],
    ["Invalid login", "登录用户名格式"],
  ] as const) {
    request.mockRejectedValueOnce(
      new Error("IMAP connection failed: " + code + " " + code + " --use-system-ca"),
    );
    test!.click();
    await waitForSolid(() =>
      expect(view.container.querySelector("[role=alert]")?.textContent).toContain(hint),
    );
    expect(view.container.textContent).toContain("IMAP 未通过");
    expect(view.container.textContent).toContain("SMTP 未测试");
    expect(view.container.textContent).not.toMatch(
      /ENOTFOUND|ECONNREFUSED|--use-system-ca|fixture/,
    );
    expect(save!.disabled).toBe(true);
  }
  setInput(form.querySelector<HTMLInputElement>("input[type=email]")!, "qa@gmail.com");
  flush();
  request.mockRejectedValueOnce(new Error("IMAP AUTHENTICATIONFAILED"));
  test!.click();
  await waitForSolid(() => {
    const alert = view.container.querySelector("[role=alert]")?.textContent;
    expect(alert).toContain("用户名或密码验证失败");
    expect(alert).toContain("两步验证");
  });
  request.mockResolvedValueOnce({ imap: "ok" }).mockReturnValueOnce(smtp.promise);
  test!.click();
  await waitForSolid(() => expect(view.container.textContent).toContain("SMTP 测试中"));
  expect(view.container.textContent).toContain("IMAP 已通过");
  stale.resolve({ imap: "ok", smtp: "ok" });
  await stale.promise;
  flush();
  expect(test!.disabled).toBe(true);
  smtp.reject(new Error("SMTP ETIMEDOUT: Greeting never received"));
  await waitForSolid(() => expect(view.container.textContent).toContain("SMTP 未通过"));
  expect(view.container.textContent).toContain("IMAP 已通过");
  expect(view.container.textContent).toContain("欢迎信息");
  expect(save!.disabled).toBe(true);
  request.mockResolvedValueOnce({ imap: "ok" }).mockResolvedValueOnce({ smtp: "ok" });
  test!.click();
  await waitForSolid(() => expect(save!.disabled).toBe(false));
  expect(view.container.textContent).toContain("SMTP 已通过");
});
