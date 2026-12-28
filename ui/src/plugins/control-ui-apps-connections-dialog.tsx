import { Show } from "solid-js";
import "../components/modal-dialog.tsx";
import { Icon } from "../components/solid/icon.tsx";
import {
  GitHubConnectionError,
  GitHubConnectionSetup,
  GitHubVerification,
} from "../features/github-connections/github-identity-view.tsx";
import type { createGitHubIdentityView } from "../lib/reactive/domain-github-identity.ts";
import { t } from "../lib/reactive/i18n.ts";
import { EmailAccounts } from "../pages/profile/email-accounts.tsx";
import type { AppsConnectionsCopy } from "./control-ui-apps-connections.tsx";
import {
  GmailConnectionsDialog,
  type GmailConnectionsController,
} from "./control-ui-gmail-connections.tsx";
import {
  GoogleWorkspaceConnectionDialog,
  type GoogleWorkspaceConnectionsController,
  type GoogleWorkspaceService,
} from "./control-ui-google-workspace-connections.tsx";
import {
  OutlookMailConnectionsDialog,
  type OutlookMailConnectionsController,
} from "./control-ui-outlook-mail-connections.tsx";

type ConnectionDialog =
  | "email-add"
  | "email-manage"
  | "github"
  | "gmail"
  | "outlook-mail"
  | GoogleWorkspaceService;

function isGoogleWorkspaceService(value: ConnectionDialog): value is GoogleWorkspaceService {
  return value === "drive" || value === "sheets" || value === "docs";
}

export function AppsConnectionsDialog(props: {
  current: ConnectionDialog;
  copy: AppsConnectionsCopy;
  gmail: GmailConnectionsController;
  outlookMail: OutlookMailConnectionsController;
  googleWorkspace: GoogleWorkspaceConnectionsController;
  github: ReturnType<typeof createGitHubIdentityView>;
  disconnecting: boolean;
  close: () => void;
  confirmDisconnect: (key: string, title: string, disconnect: () => Promise<void>) => Promise<void>;
}) {
  const title = () =>
    props.current === "github"
      ? props.copy.github
      : props.current === "outlook-mail"
        ? props.copy.outlookMail
        : props.current === "gmail"
          ? props.copy.gmail
          : props.current === "drive"
            ? props.copy.googleDrive
            : props.current === "sheets"
              ? props.copy.googleSheets
              : props.current === "docs"
                ? props.copy.googleDocs
                : props.copy.mail;
  return (
    <openclaw-modal-dialog
      label={title()}
      style={{
        "--openclaw-modal-width":
          props.current === "gmail" ||
          props.current === "outlook-mail" ||
          isGoogleWorkspaceService(props.current)
            ? "720px"
            : "640px",
      }}
      onModal-cancel={() => props.close()}
    >
      <div class="oc-dialog apps-connections__dialog">
        <div class="oc-dialog__header">
          <h2 class="oc-dialog__title">{title()}</h2>
          <button
            type="button"
            class="btn btn--sm oc-dialog__close"
            aria-label={t("common.close")}
            onClick={() => props.close()}
          >
            <Icon name="x" />
          </button>
        </div>
        <div class="oc-dialog__body apps-connections__dialog-body">
          {props.current === "github" ? (
            <>
              <p>{props.copy.githubDescription}</p>
              {props.github.read().statusReadable ? (
                <GitHubVerification identity={props.github} />
              ) : null}
              <GitHubConnectionSetup identity={props.github} />
              <GitHubConnectionError
                error={props.github.read().error}
                completion={props.github.read().completion}
                control={
                  <button class="btn btn--sm" onClick={() => void props.github.verify()}>
                    {t("common.retry")}
                  </button>
                }
              />
            </>
          ) : props.current === "gmail" ? (
            <GmailConnectionsDialog
              controller={props.gmail}
              copy={props.copy}
              disconnecting={props.disconnecting}
              confirmDisconnect={props.confirmDisconnect}
            />
          ) : props.current === "outlook-mail" ? (
            <OutlookMailConnectionsDialog
              controller={props.outlookMail}
              copy={props.copy}
              disconnecting={props.disconnecting}
              confirmDisconnect={props.confirmDisconnect}
            />
          ) : isGoogleWorkspaceService(props.current) ? (
            <GoogleWorkspaceConnectionDialog
              service={props.current}
              controller={props.googleWorkspace}
              copy={props.copy}
              disconnecting={props.disconnecting}
              confirmDisconnect={props.confirmDisconnect}
            />
          ) : (
            <EmailAccounts
              initialAction={props.current === "email-add" ? "add" : undefined}
              saveSentCopyLabel={props.copy.saveToSent}
            />
          )}
        </div>
      </div>
    </openclaw-modal-dialog>
  );
}

export function PendingGitHubStatus(props: {
  github: ReturnType<typeof createGitHubIdentityView>;
  copy: AppsConnectionsCopy;
}) {
  return (
    <div
      role="status"
      aria-busy={props.github.read().loading ? "true" : "false"}
      class="apps-connections__card"
    >
      <span class="apps-connections__row-icon" aria-hidden="true">
        <Icon name="github" />
      </span>
      <span class="apps-connections__row-copy">
        {props.copy.github}
        <Show
          when={!props.github.read().loading}
          fallback={
            <span
              class="apps-connections__placeholder"
              aria-label={t("githubConnections.checking")}
            />
          }
        >
          {" · "}
          {t("githubConnections.statusUnavailable")}
        </Show>
      </span>
      <Show when={!props.github.read().loading && props.github.read().statusReadable}>
        <button class="btn btn--sm" onClick={() => void props.github.verify()}>
          {t("common.retry")}
        </button>
      </Show>
    </div>
  );
}

export function InlineGitHubAuthorization(props: {
  active: boolean;
  pendingTitle: string;
  title: string;
  github: ReturnType<typeof createGitHubIdentityView>;
  close: () => void;
}) {
  return (
    <Show
      when={props.active}
      fallback={
        <section
          class="apps-connections__section"
          aria-busy="true"
          aria-labelledby="apps-connections-pending"
        >
          <div class="apps-connections__section-heading">
            <h2 id="apps-connections-pending">{props.pendingTitle}</h2>
          </div>
          <div class="apps-connections__cards" aria-hidden="true">
            <div class="apps-connections__card">
              <span class="apps-connections__placeholder" />
            </div>
            <div class="apps-connections__card">
              <span class="apps-connections__placeholder" />
            </div>
          </div>
        </section>
      }
    >
      <section
        class="apps-connections__card apps-connections__github-auth"
        aria-label={props.title}
      >
        <div class="apps-connections__section-heading">
          <h2>{props.title}</h2>
          <button class="btn btn--sm" aria-label={t("common.close")} onClick={() => props.close()}>
            <Icon name="x" />
          </button>
        </div>
        <GitHubConnectionSetup identity={props.github} />
      </section>
    </Show>
  );
}
