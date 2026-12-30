import { Show } from "solid-js";
import { InlineAlert } from "../components/solid/inline-alert.tsx";
import { i18n } from "../i18n/index.ts";

export function googleAuthorizationFailure(error: string) {
  const zh = i18n.getLocale().startsWith("zh");
  switch (error) {
    case "access_denied":
      return zh
        ? "Google 未授予访问权限。若你取消了授权，请重新连接。若提示仅限测试用户，请联系应用管理员核对测试名单。"
        : "Google did not grant access. If you cancelled, connect again. If Google only allows test users, ask the app administrator to check the test list.";
    case "org_internal":
      return zh
        ? "此应用仅对指定组织开放。请使用该组织的 Google 账号，或联系应用管理员确认准入范围。"
        : "This app is limited to one organization. Use a Google account from that organization or check eligibility with the app administrator.";
    case "admin_policy_enforced":
      return zh
        ? "组织策略限制了访问。请联系 Google Workspace 管理员审核应用及所需权限。"
        : "Your organization restricts access. Ask your Google Workspace administrator to review this app and its permissions.";
    case "restricted_client":
      return zh
        ? "Google 限制了此应用的访问。请联系应用管理员核对 OAuth 配置和发布状态。"
        : "Google restricted this app. Ask the app administrator to check OAuth configuration and publishing status.";
    default:
      return error;
  }
}

export type GoogleConsentCopy = {
  googleFirstHint: string;
  googleMoreHint: string;
  googleSharedGrant: string;
  googleWaiting: string;
  googleCancel: string;
  googleSkipped: string;
  googleExpired: string;
};
export type GoogleConsentState = "waiting" | "missing" | "expired" | null;
export function GoogleConsent(props: {
  copy: GoogleConsentCopy;
  state: GoogleConsentState;
  additional: boolean;
  cancel: () => void;
  grant?: () => void;
  label?: string;
  busy: boolean;
}) {
  const waiting = () => props.state === "waiting";
  return (
    <>
      <Show when={props.state === "missing" || props.state === "expired"}>
        <InlineAlert tone="danger">
          {props.state === "expired" ? props.copy.googleExpired : props.copy.googleSkipped}
        </InlineAlert>
      </Show>
      <InlineAlert
        tone="warning"
        action={
          <Show
            when={waiting()}
            fallback={
              <Show when={props.grant}>
                <button
                  type="button"
                  class="btn primary btn--sm"
                  disabled={props.busy}
                  onClick={() => props.grant?.()}
                >
                  {props.label}
                </button>
              </Show>
            }
          >
            <button type="button" class="btn btn--sm" onClick={() => props.cancel()}>
              {props.copy.googleCancel}
            </button>
          </Show>
        }
      >
        <Show when={waiting()}>
          <strong>{props.copy.googleWaiting} </strong>
        </Show>
        <Show when={props.grant}>
          <strong>{props.copy.googleSharedGrant} </strong>
        </Show>
        {props.additional ? props.copy.googleMoreHint : props.copy.googleFirstHint}
      </InlineAlert>
    </>
  );
}
