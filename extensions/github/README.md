# GitHub

Read GitHub issues, pull requests, and commits beside your conversation in
OpenClaw. This official plugin is included with OpenClaw and enabled by default.

## What it adds

- Hover or focus issue and pull request links for a quick preview.
- Open supported GitHub links in the reader beside chat.
- Read descriptions, discussion and review comments, and expandable file diffs.
- Inspect pull request checks for the current head commit and refresh their status.
- Ask the agent to read a known issue, pull request, or commit with `github_read`.
- Read a completed Actions job log by giving `github_read` its job URL.
- Find issues and pull requests in a chosen repository with `github_search`.

## Get started

Hover or focus a GitHub issue, pull request, or commit link in chat to preview it. Click the link to read it beside chat. The reader opens
beside the conversation. Use **Open on GitHub** for the full page.

Manage the plugin from **Plugins → GitHub**. If you use a plugin allowlist, include
`github` in that list. Disabling the plugin removes previews and the reader;
GitHub links then open externally.

## Tools and access

The `github_read` agent tool accepts a supported `https://github.com/` item URL
and optional `refresh: true`. It returns the same bounded document as the reader,
including applicable comments, file changes, checks, and partial-result markers.
The Gateway selects the reader identity, so sandboxed agents do
not need GitHub credentials or network access in their shells.

Actions job URLs use `/OWNER/REPO/actions/runs/RUN_ID/job/JOB_ID`. The tool reads
the last 64 KiB of the completed job's log and includes its run, job, conclusion,
and commit identity. Earlier output is explicitly marked omitted. Logs remain
read-only, are redacted and treated as untrusted content, and are fetched fresh.
Unavailable logs return an error; the selected identity may need Actions read
access. Download URLs and credentials stay in the Gateway. UI job links continue
to open on GitHub, and no CI rerun or archive download is provided.

`github_search` requires `repository: "owner/repo"` and `kind: "issue" | "pull"`.
Search each kind separately when you need both; this also works with GitHub App
user tokens. Optional fields are plain-text `query` keywords,
`state: "all" | "open" | "closed"`, and `page` (1–50). It returns up to 20 matches,
most recently updated first.
Repeat the same filters with `nextPage` to continue; read a result URL with
`github_read`. `incomplete` reports an incomplete GitHub search, and `limited`
means more than GitHub's first 1,000 matches exist. Refine the filters in either
case. Query text cannot contain GitHub qualifiers, quotes, backslashes or parentheses.

Both tools are included in the coding profile and default sandbox allowlist. Explicit
tool allowlists and deny rules still apply; disabling the plugin removes both tools.
The plugin does not provide a GitHub Copilot model provider.

In chats and scheduled tasks, `github_read` and `github_search` use the requesting operator's connected
personal GitHub account first. This includes private repositories that GitHub
allows the account to access. Results appear in the conversation, so only ask
for private content where it is appropriate to share. If the connection expires,
verify it in Apps & connections. When GitHub explicitly reports an organization OAuth App restriction, ask an
organization owner to approve the app. Signing in again does not resolve this policy.
For eligible local runs, the Gateway can retry the read using a stored GitHub CLI
credential for the same login and verified numeric account ID. It remembers
the restriction in memory for ten minutes per connection and organization, then
tries Personal again on the next request. Set `personalOnly: true` for a read
that must use the connected account exclusively. Other tool restrictions still
apply. Git SSH can supply Git objects and refs, but cannot query issues or reviews.

Without a personal connection, these tools retain public-only access. Ordinary
github.com previews and the side reader use the viewer's existing **My GitHub**
connection first, including private repositories the viewer can read. Without
that connection, they only show public repositories. If access fails, select
**Open on GitHub** and check the account signed in there. Neither tool changes issues, posts comments,
or merges pull requests. GitHub rate limits and result size limits still apply.

See the [GitHub plugin documentation](https://docs.openclaw.ai/plugins/github) for
reader behavior, access, and troubleshooting. For model access, see the separate
[GitHub Copilot provider](https://docs.openclaw.ai/providers/github-copilot).
