---
summary: "Connect Gmail, Google Drive, Google Sheets, and Google Docs through local Google OAuth"
read_when:
  - You are connecting or troubleshooting Gmail, Drive, Sheets, or Docs in Apps & connections
  - You are choosing per-action Allow, Ask every time, or Deny policies for Google Workspace
title: "Google Workspace plugin"
---

The bundled `google-workspace` plugin connects Google accounts from **Apps & connections**. OAuth tokens and per-action policies stay in the local OpenClaw state database; the agent does not read a `gmail-credentials.json` file.

## Accounts and authorization

- Gmail supports multiple connected accounts.
- Google Drive, Google Sheets, and Google Docs each use one connected account.
- All four services can share one Google Desktop OAuth client. Enable the Gmail API, Google Drive API, Google Sheets API, and Google Docs API in that client's Google Cloud project before connecting the corresponding service.
- Drive, Sheets, and Docs connections are independent and may use different Google accounts. Sheets and Docs use their own OAuth grants; a file id succeeds when that service's connected account can access it.
- A missing scope is shown as **Needs additional Google authorization**. Changing only an execution policy does not restart OAuth.

The local callback listener uses a temporary loopback port. Browser authorization can succeed while the Gateway token exchange fails if the Gateway process cannot reach Google. Configure the Gateway process's `HTTPS_PROXY`, `HTTP_PROXY`, or `ALL_PROXY` environment when the browser uses a proxy that command-line processes do not inherit.

## Execution policies

Each management row combines the local execution policy with the Google scope state:

- **Allow**: execute without an approval prompt.
- **Ask every time**: require an interactive approval. Cron runs do not show approval UI and treat Ask as allowed.
- **Deny**: block both interactive and cron calls.

Policies are enforced before the tool call. Drive shared/private operations are classified from Drive metadata. Until Sheets and Docs can classify ownership through their own grants, edits conservatively use the shared-write policy and never borrow a separate Drive connection.

## Current tool coverage

Gmail can list accounts, drafts, and labels; search with pagination; read nested MIME messages with plain-text or HTML fallback; download attachment contents into the conversation; save drafts; send mail; manage labels and read state; import mail; and move messages to or from trash. A Gmail OAuth connection is preferred over a matching generic IMAP/SMTP account.

Drive can list/search files, read metadata, download binary files into the conversation, upload conversation attachments, create empty files or folders, rename/describe/move files, inspect and grant sharing permissions, move files to or from trash, and permanently delete files. Drive uploads accept only managed conversation `mediaId` values, never local filesystem paths. Google-native Docs and Sheets use their dedicated tools or must first be exported to a binary format.

Sheets can read spreadsheets and ranges, create spreadsheets, update or clear values, and apply bounded `batchUpdate` requests for structure and formatting. Docs can read, create, and apply bounded `batchUpdate` edits.

Large Gmail bodies are capped at 200,000 characters and report `bodyTruncated: true`. Drive binary transfers and Gmail attachment downloads are capped at 25 MiB per file. Sheets value writes accept at most 1,000 rows and 100 cells per row. Sheets and Docs batch updates accept at most 100 requests per call.
