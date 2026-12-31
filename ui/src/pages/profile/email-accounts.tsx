import { asOptionalRecord } from "@openclaw/normalization-core/record-coerce";
import { createMemo, createSignal, For, onSettled, Show } from "solid-js";
import type { ApplicationContext } from "../../app/context-types.ts";
import { hasOperatorAdminAccess } from "../../app/operator-access.ts";
import { SensitiveInput } from "../../components/sensitive-input.tsx";
import { InlineAlert } from "../../components/solid/inline-alert.tsx";
import {
  SettingsRow,
  SettingsSection,
  SettingsStatus,
  SettingsValue,
} from "../../components/solid/settings-ui.tsx";
import { Switch } from "../../components/solid/switch.tsx";
import { registerProfileEnglish } from "../../i18n/locales/en-profile.ts";
import { registerSettingsEnglish } from "../../i18n/locales/en-settings.ts";
import { currentConfigObject } from "../../lib/config/config-state-model.ts";
import { formatUiError } from "../../lib/format-error.ts";
import { useApplication } from "../../lib/reactive/context.ts";
import { registerEnglishCatalog, t } from "../../lib/reactive/i18n.ts";
import { mailErrorHint, type Draft, draftFromAccount, emptyDraft } from "./email-account-draft.ts";
import "./email-accounts.css";
registerEnglishCatalog(registerProfileEnglish);
registerEnglishCatalog(registerSettingsEnglish);

export function configuredEmailAccounts(config: Record<string, unknown> | null) {
  const plugins = asOptionalRecord(config?.plugins);
  const entries = asOptionalRecord(plugins?.entries);
  const imap = asOptionalRecord(entries?.imap);
  const pluginConfig = asOptionalRecord(imap?.config);
  return asOptionalRecord(pluginConfig?.accounts) ?? {};
}

function passwordSecretName(value: unknown): string | undefined {
  const ref = asOptionalRecord(asOptionalRecord(value)?.password);
  return ref?.source === "store" && typeof ref.id === "string" ? ref.id : undefined;
}

export async function removeConfiguredEmailAccount(
  context: Pick<ApplicationContext, "gateway" | "runtimeConfig">,
  id: string,
  value: unknown,
) {
  const client = context.gateway.snapshot.client;
  if (!client) {
    throw new Error(t("profilePage.email.deleteFailed"));
  }
  const saved = await context.runtimeConfig.patchFromSnapshot(() => ({
    options: {
      note: "Remove email account",
      raw: { plugins: { entries: { imap: { config: { accounts: { [id]: null } } } } } },
    },
  }));
  if (!saved) {
    throw new Error(t("profilePage.email.deleteFailed"));
  }
  const secret = passwordSecretName(value);
  if (secret) {
    await client.request("secrets.store.delete", { name: secret }).catch(() => undefined);
  }
}

function validMailHost(value: string) {
  const host = value.trim();
  if (host.includes(":")) {
    if (!/^[0-9a-f:.]+$/i.test(host)) {
      return false;
    }
    return URL.canParse("http://[" + host + "]");
  }
  if (/^[0-9.]+$/.test(host)) {
    const parts = host.split(".");
    return (
      parts.length === 4 &&
      parts.every((part) => /^(0|[1-9]\d{0,2})$/.test(part) && Number(part) <= 255)
    );
  }
  return (
    host.length <= 253 &&
    host
      .split(".")
      .every((label) => /^[\p{L}\p{N}](?:[\p{L}\p{N}-]{0,61}[\p{L}\p{N}])?$/u.test(label))
  );
}

function invalidField(draft: Draft) {
  for (const key of ["email", "from"] as const) {
    const [local, domain, extra] = draft[key].trim().split("@");
    if (
      !local ||
      !domain ||
      extra !== undefined ||
      !/^[^\s<>(),;:\\"[\].]+(?:\.[^\s<>(),;:\\"[\].]+)*$/u.test(local) ||
      domain.includes(":") ||
      !validMailHost(domain)
    ) {
      return key;
    }
  }
  for (const key of ["imapHost", "smtpHost"] as const) {
    if (!validMailHost(draft[key])) {
      return key;
    }
  }
  return undefined;
}

function draftAccount(draft: Draft, password: unknown) {
  const imapPort = Number(draft.imapPort);
  const smtpPort = Number(draft.smtpPort);
  const invalid = invalidField(draft);
  if (invalid) {
    const hint =
      invalid === "email" || invalid === "from"
        ? "profilePage.email.invalidEmail"
        : "profilePage.email.invalidHost";
    throw new Error(
      t("profilePage.email." + (invalid === "email" ? "address" : invalid)) + " — " + t(hint),
    );
  }
  if (!draft.user.trim()) {
    throw new Error(t("profilePage.email.usernameHint"));
  }
  if (!draft.imapHost.trim() || !draft.smtpHost.trim()) {
    throw new Error(t("profilePage.email.missingFields"));
  }
  if (!Number.isInteger(imapPort) || imapPort < 1 || imapPort > 65535) {
    throw new Error(t("profilePage.email.invalidPort"));
  }
  if (!Number.isInteger(smtpPort) || smtpPort < 1 || smtpPort > 65535) {
    throw new Error(t("profilePage.email.invalidPort"));
  }
  return {
    email: draft.email.trim(),
    from: draft.from.trim(),
    host: draft.imapHost.trim(),
    port: imapPort,
    secure: true,
    user: draft.user.trim(),
    password,
    mailbox: "INBOX",
    saveSentCopy: draft.saveSentCopy,
    ...(draft.saveSentCopy && draft.sentMailbox.trim()
      ? { sentMailbox: draft.sentMailbox.trim() }
      : {}),
    smtp: {
      host: draft.smtpHost.trim(),
      port: smtpPort,
      security: draft.smtpSecurity,
    },
  };
}

export function EmailAccounts(props: { initialAction?: "add"; saveSentCopyLabel?: string } = {}) {
  const context = useApplication();
  const [revision, setRevision] = createSignal(0, { ownedWrite: true });
  const [draft, setDraft] = createSignal<Draft | null>(
    props.initialAction === "add" ? emptyDraft() : null,
    { ownedWrite: true },
  );
  const [busy, setBusy] = createSignal<"test" | "save" | "delete" | null>(null, {
    ownedWrite: true,
  });
  let activeTest: AbortController | undefined;
  const [stage, setStage] = createSignal<"imap" | "smtp" | "imapFailed" | "smtpFailed" | null>(
    null,
    { ownedWrite: true },
  );
  const [error, setError] = createSignal<string | null>(null, { ownedWrite: true });
  const [tested, setTested] = createSignal<string | null>(null, { ownedWrite: true });
  const [passwordRevealed, setPasswordRevealed] = createSignal(false, { ownedWrite: true });
  onSettled(() => {
    const stop = context.runtimeConfig.subscribe(() => setRevision((value) => value + 1));
    void context.runtimeConfig.ensureLoaded();
    return () => {
      activeTest?.abort();
      stop();
    };
  });

  const config = () => {
    revision();
    return currentConfigObject(context.runtimeConfig.state);
  };
  const accounts = createMemo(() => Object.entries(configuredEmailAccounts(config())));
  const canConfigure = createMemo(
    () =>
      context.runtimeConfig.canPatch === true &&
      hasOperatorAdminAccess(context.gateway.snapshot.hello?.auth ?? null),
  );
  const fingerprint = (value: Draft) =>
    JSON.stringify({ ...value, password: value.password.length });
  const [advancedOpen, setAdvancedOpen] = createSignal(false, { ownedWrite: true });
  const isGmail = (email: string) => /@(?:gmail|googlemail)\.com$/i.test(email.trim());
  const edited = new Set<keyof Draft>();
  const update = (patch: Partial<Draft>) => {
    const current = draft();
    if (!current) {
      return;
    }
    const next = { ...current, ...patch };
    for (const key of ["user", "from", "imapHost", "smtpHost"] as const) {
      if (patch[key] !== undefined) {
        edited.add(key);
      }
    }
    if (patch.smtpPort === "465" || patch.smtpPort === "587") {
      next.smtpSecurity = patch.smtpPort === "465" ? "tls" : "starttls";
    }
    if (patch.email !== undefined && !edited.has("from") && current.from === current.email) {
      next.from = patch.email;
    }
    if (patch.email !== undefined && !current.id) {
      const [local, domain] = patch.email.split("@");
      const gmail = isGmail(patch.email);
      if (!edited.has("user")) {
        next.user = gmail ? patch.email : (local ?? "");
      }

      if (!edited.has("imapHost")) {
        next.imapHost = gmail ? "imap.gmail.com" : domain ? `mail.${domain}` : "";
      }
      if (!edited.has("smtpHost")) {
        next.smtpHost = gmail ? "smtp.gmail.com" : domain ? `mail.${domain}` : "";
      }
    }
    activeTest?.abort();
    if (activeTest) {
      activeTest = undefined;
      setBusy(null);
    }
    setStage(null);
    setDraft(next);
    setTested(null);
    setError(null);
  };

  async function test() {
    const current = draft();
    const client = context.gateway.snapshot.client;
    if (!current || !client || !current.password) {
      setError(t("profilePage.email.passwordRequired"));
      return;
    }
    if (activeTest) {
      return;
    }
    const controller = new AbortController();
    activeTest = controller;
    const { signal } = controller;
    let protocol: "IMAP" | "SMTP" | undefined;
    try {
      setTested(null);
      setBusy("test");
      setError(null);
      setStage(null);
      const params = {
        ...(current.id && current.savedPassword !== undefined ? { accountId: current.id } : {}),
        account: draftAccount(current, current.savedPassword ?? current.password),
      };
      protocol = "IMAP";
      setStage("imap");
      const result = await client.request<{ imap: string; smtp?: string }>(
        "email.testConnection",
        { ...params, protocol: "imap" },
        { signal },
      );
      if (signal.aborted) {
        return;
      }
      if (result.imap !== "ok") {
        throw new Error(t("profilePage.email.failed"));
      }
      // A gateway predating staged checks returns both results in one call.
      if (result.smtp !== "ok") {
        protocol = "SMTP";
        setStage("smtp");
        const smtp = await client.request<{ smtp: string }>(
          "email.testConnection",
          { ...params, protocol: "smtp" },
          { signal },
        );
        if (signal.aborted) {
          return;
        }
        if (smtp.smtp !== "ok") {
          throw new Error(t("profilePage.email.failed"));
        }
      }
      setStage(null);
      setTested(fingerprint(current));
    } catch (cause) {
      if (signal.aborted) {
        return;
      }
      const message = formatUiError(cause);
      if (!protocol) {
        if (invalidField(current) === "from") {
          setAdvancedOpen(true);
        }
        setError(message);
        return;
      }
      if (/SMTP connection to/i.test(message)) {
        protocol = "SMTP";
      }
      setStage(protocol === "IMAP" ? "imapFailed" : "smtpFailed");
      const hint = mailErrorHint(message, protocol);
      const gmail =
        isGmail(current.email) ||
        /^(?:imap|smtp)\.gmail\.com$/i.test(
          protocol === "IMAP" ? current.imapHost : current.smtpHost,
        );
      setError(
        protocol +
          " · " +
          t("profilePage.email." + hint) +
          (gmail && hint === "authError" ? " " + t("profilePage.email.gmailHint") : ""),
      );
    } finally {
      if (activeTest === controller) {
        activeTest = undefined;
        setBusy(null);
      }
    }
  }

  async function save() {
    const current = draft();
    const client = context.gateway.snapshot.client;
    if (!current || !client || tested() !== fingerprint(current)) {
      setError(t("profilePage.email.testFirst"));
      return;
    }
    const old = current.id ? configuredEmailAccounts(config())[current.id] : undefined;
    const oldSecret = passwordSecretName(old);
    const usesSavedPassword = current.savedPassword !== undefined;
    const secretName = usesSavedPassword
      ? undefined
      : `OPENCLAW_EMAIL_${crypto.randomUUID().replaceAll("-", "").toUpperCase()}`;
    let staged = false;
    try {
      setBusy("save");
      setError(null);
      if (secretName) {
        await client.request("secrets.store.set", {
          name: secretName,
          value: current.password,
          kind: "secret",
          allowedHosts: [],
        });
        staged = true;
      }
      const id = current.id ?? `mail_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
      const currentAccounts = configuredEmailAccounts(config());
      const password = current.savedPassword ?? {
        source: "store",
        provider: "default",
        id: secretName,
      };
      const saved = await context.runtimeConfig.patchFromSnapshot(() => ({
        options: {
          note: current.id ? "Update email account" : "Add email account",
          raw: {
            plugins: {
              entries: {
                imap: {
                  enabled: true,
                  config: {
                    accounts: {
                      ...currentAccounts,
                      [id]: draftAccount(current, password),
                    },
                  },
                },
              },
            },
          },
        },
      }));
      if (!saved) {
        throw new Error(t("profilePage.email.saveFailed"));
      }
      staged = false;
      if (secretName && oldSecret && oldSecret !== secretName) {
        await client.request("secrets.store.delete", { name: oldSecret }).catch(() => undefined);
      }
      setDraft(null);
      setTested(null);
      setPasswordRevealed(false);
    } catch (cause) {
      setError(formatUiError(cause));
    } finally {
      if (staged && secretName) {
        await client.request("secrets.store.delete", { name: secretName }).catch(() => undefined);
      }
      setBusy(null);
    }
  }

  async function remove(id: string, value: unknown) {
    try {
      setBusy("delete");
      setError(null);
      await removeConfiguredEmailAccount(context, id, value);
    } catch (cause) {
      setError(formatUiError(cause));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div data-component="email-accounts">
      <SettingsSection
        title={t("profilePage.email.title")}
        description={t("profilePage.email.description")}
        actions={
          <Show when={!draft()}>
            <button
              class="btn btn--sm"
              onClick={() => {
                setPasswordRevealed(false);
                edited.clear();
                setError(null);
                setStage(null);
                setTested(null);
                setAdvancedOpen(false);
                setDraft(emptyDraft());
              }}
            >
              {t("profilePage.email.add")}
            </button>
          </Show>
        }
      >
        <Show when={error()}>
          <InlineAlert tone="danger" role="alert">
            {error()}
          </InlineAlert>
        </Show>
        <Show when={!draft() && accounts().length === 0}>
          <SettingsRow title={t("profilePage.email.empty")} />
        </Show>
        <Show when={!draft() && canConfigure()}>
          <For each={accounts()}>
            {([id, value]) => {
              const account = asOptionalRecord(value);
              return (
                <SettingsRow
                  title={typeof account?.email === "string" ? account.email : id}
                  description={typeof account?.host === "string" ? account.host : undefined}
                  control={
                    <span class="settings-row__actions">
                      <SettingsStatus kind="ok" label={t("profilePage.email.connected")} />
                      <button
                        class="btn btn--sm"
                        disabled={busy() !== null || !canConfigure()}
                        onClick={() => {
                          setPasswordRevealed(false);
                          setError(null);
                          setStage(null);
                          setTested(null);
                          edited.clear();
                          const saved = draftFromAccount(id, value);
                          setAdvancedOpen(saved.from !== saved.email);
                          setDraft(saved);
                        }}
                      >
                        {t("profilePage.email.edit")}
                      </button>
                      <button
                        class="btn btn--sm btn--danger"
                        disabled={busy() !== null || !canConfigure()}
                        onClick={() => void remove(id, value)}
                      >
                        {t("common.delete")}
                      </button>
                    </span>
                  }
                />
              );
            }}
          </For>
        </Show>
        <Show when={draft()}>
          {(current) => (
            <div class="email-account-form">
              <label>
                {t("profilePage.email.address")}
                <input
                  class="settings-input"
                  type="email"
                  aria-invalid={error() && invalidField(current()) === "email" ? "true" : undefined}
                  value={current().email}
                  onInput={(event) => update({ email: event.currentTarget.value })}
                />
              </label>
              <div class="email-account-form__field">
                <label for="email-account-password">{t("profilePage.email.password")}</label>
                <SensitiveInput
                  id="email-account-password"
                  nativeMask
                  value={current().password}
                  revealed={passwordRevealed()}
                  onInput={(value) => update({ password: value, savedPassword: undefined })}
                  onToggle={() => setPasswordRevealed((value) => !value)}
                />
              </div>
              <div class="email-account-form__field">
                <div class="email-account-form__heading">
                  <label for="email-account-user">{t("profilePage.email.username")}</label>
                  <span id="email-account-user-hint">
                    {t(
                      isGmail(current().email)
                        ? "profilePage.email.gmailHint"
                        : "profilePage.email.usernameHint",
                    )}
                  </span>
                </div>
                <input
                  id="email-account-user"
                  aria-describedby="email-account-user-hint"
                  class="settings-input"
                  autocomplete="username"
                  autocapitalize="none"
                  autocorrect="off"
                  spellcheck="false"
                  required
                  value={current().user}
                  onInput={(event) => update({ user: event.currentTarget.value })}
                />
              </div>
              <label>
                {t("profilePage.email.imapHost")}
                <input
                  class="settings-input"
                  aria-invalid={
                    error() && invalidField(current()) === "imapHost" ? "true" : undefined
                  }
                  value={current().imapHost}
                  onInput={(event) => update({ imapHost: event.currentTarget.value })}
                />
              </label>
              <label>
                {t("profilePage.email.imapPort")}
                <input
                  class="settings-input"
                  inputmode="numeric"
                  value={current().imapPort}
                  onInput={(event) => update({ imapPort: event.currentTarget.value })}
                />
              </label>
              <label>
                {t("profilePage.email.smtpHost")}
                <input
                  class="settings-input"
                  aria-invalid={
                    error() && invalidField(current()) === "smtpHost" ? "true" : undefined
                  }
                  value={current().smtpHost}
                  onInput={(event) => update({ smtpHost: event.currentTarget.value })}
                />
              </label>
              <label>
                {t("profilePage.email.smtpPort")}
                <input
                  class="settings-input"
                  inputmode="numeric"
                  value={current().smtpPort}
                  onInput={(event) => update({ smtpPort: event.currentTarget.value })}
                />
              </label>
              <label>
                {t("profilePage.email.smtpSecurity")}
                <select
                  class="settings-input"
                  value={current().smtpSecurity}
                  onChange={(event) =>
                    update({ smtpSecurity: event.currentTarget.value as Draft["smtpSecurity"] })
                  }
                >
                  <option value="starttls">STARTTLS</option>
                  <option value="tls">SSL/TLS</option>
                </select>
              </label>
              <details
                class="email-account-form__advanced"
                open={advancedOpen()}
                onToggle={(event) => setAdvancedOpen(event.currentTarget.open)}
              >
                <summary>{t("configForm.advancedSettings")}</summary>
                <label>
                  {t("profilePage.email.customFrom")}
                  <input
                    class="settings-input"
                    type="email"
                    aria-invalid={
                      error() && invalidField(current()) === "from" ? "true" : undefined
                    }
                    value={current().from}
                    onInput={(event) => update({ from: event.currentTarget.value })}
                  />
                </label>
              </details>
              <SettingsRow
                title={props.saveSentCopyLabel ?? t("profilePage.email.saveSentCopy")}
                description={t("profilePage.email.saveSentCopyDescription")}
                control={
                  <Switch
                    ariaLabel={props.saveSentCopyLabel ?? t("profilePage.email.saveSentCopy")}
                    checked={current().saveSentCopy}
                    onChange={(checked) => update({ saveSentCopy: checked })}
                  />
                }
              />
              <Show when={current().saveSentCopy}>
                <label>
                  {t("profilePage.email.sentMailbox")}
                  <input
                    class="settings-input"
                    value={current().sentMailbox}
                    placeholder={t("profilePage.email.sentMailboxPlaceholder")}
                    onInput={(event) => update({ sentMailbox: event.currentTarget.value })}
                  />
                  <span class="settings-control__description">
                    {t("profilePage.email.sentMailboxDescription")}
                  </span>
                </label>
              </Show>
              <SettingsValue
                value={
                  busy() === "test"
                    ? t("profilePage.email.testing")
                    : tested() === fingerprint(current())
                      ? t("profilePage.email.testPassed")
                      : t("profilePage.email.testRequired")
                }
              />
              <Show when={stage() || tested()}>
                <div role="status">
                  IMAP{" "}
                  {t(
                    "profilePage.email." +
                      (stage() === "imap"
                        ? "checking"
                        : stage() === "imapFailed"
                          ? "failed"
                          : "passed"),
                  )}
                  {" · SMTP "}
                  {t(
                    "profilePage.email." +
                      (stage() === "smtp"
                        ? "checking"
                        : stage() === "smtpFailed"
                          ? "failed"
                          : tested()
                            ? "passed"
                            : "notTested"),
                  )}
                </div>
              </Show>
              <div class="email-account-form__actions">
                <button
                  class="btn btn--sm"
                  disabled={busy() !== null && busy() !== "test"}
                  onClick={() => {
                    if (activeTest) {
                      activeTest.abort();
                      activeTest = undefined;
                      setStage(null);
                      setBusy(null);
                      return;
                    }
                    setStage(null);
                    setTested(null);
                    setDraft(null);
                    setError(null);
                    setPasswordRevealed(false);
                  }}
                >
                  {t("common.cancel")}
                </button>
                <button class="btn btn--sm" disabled={busy() !== null} onClick={() => void test()}>
                  {busy() === "test" ? t("profilePage.email.testing") : t("profilePage.email.test")}
                </button>
                <button
                  class="btn btn--sm primary"
                  disabled={busy() !== null || tested() !== fingerprint(current())}
                  onClick={() => void save()}
                >
                  {busy() === "save" ? t("profilePage.email.saving") : t("common.save")}
                </button>
              </div>
            </div>
          )}
        </Show>
      </SettingsSection>
    </div>
  );
}
