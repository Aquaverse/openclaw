import { Type } from "typebox";
import type { OpenClawPluginApi } from "../api.js";
import { canonicalJson, sha256Hex } from "./canonical.js";
import {
  chatSharePrefix,
  shareVaultFile,
  type ShareVault,
  shareRequest,
  shareSession,
} from "./public-share.js";
import { jsonResult } from "./tools/task-tools.js";

const name = "nexus_public_share";
export function registerPublicShare(api: OpenClawPluginApi, vault?: ShareVault) {
  const approved = new Map<string, number>();
  const fingerprint = (run: string, call: string, binding: string, args: unknown) =>
    sha256Hex(canonicalJson([run, call, binding, args]));
  api.on("before_tool_call", (event, ctx) => {
    if (event.toolName !== name || event.params.action === "scheduled_update") {
      return;
    }
    const session = shareSession();
    const run = ctx.runId,
      call = event.toolCallId;
    if (!session || !run || !call || ctx.trigger === "cron") {
      return { block: true, blockReason: "Sign in and approve public sharing in a chat." };
    }
    const key = fingerprint(run, call, session.binding, event.params);
    const { action, filename, shareId, jobId, content } = event.params;
    return {
      requireApproval: {
        title: "AskPepio · 公开分享 / Public sharing",
        description: [
          session.origin,
          action,
          filename,
          event.params.fileId,
          shareId,
          jobId ? "允许此定时任务持续更新 / Allow future updates by job " + jobId : "",
          "持链接者无需登录即可访问 / Anyone with the link can view.",
          typeof content === "string" ? content.slice(0, 500) : "",
        ]
          .filter(Boolean)
          .join("\n"),
        severity: "warning",
        allowedDecisions: ["allow-once", "deny"],
        onResolution(decision) {
          if (decision === "allow-once") {
            for (const [k, expiry] of approved) {
              if (expiry < Date.now()) {
                approved.delete(k);
              }
            }
            approved.set(key, Date.now() + 60000);
          }
        },
      },
    };
  });
  api.registerTool(
    (ctx) => {
      const session = shareSession();
      if (!session) {
        return null;
      }
      const auto = ctx.toolBindings?.activeAutomation;
      return {
        name,
        label: "AskPepio public share",
        description:
          "Publish generated static HTML, Markdown or text as a public AskPepio link only on explicit request. For existing files use publish_file with fileId, filename (name) and updatedAt from nexus_file_get. Supply shareId only to explicitly refresh a file. Duplicate publishes return the current link without changing content or job permissions. Never start public tunnels. Use list to recover IDs, update with shareId to keep the URL, revoke to disable. Use authorize with shareId and jobId, or unassign with shareId, to manage automatic updates of an existing shared text snapshot (local files are unchanged). Optional jobId on publish/update authorizes this specific automation for future updates. In automation runs ONLY use scheduled_update with shareId and content, no jobId. No secrets or private data.",
        parameters: Type.Object(
          {
            action: Type.Union(
              [
                "publish",
                "publish_file",
                "list",
                "authorize",
                "unassign",
                "update",
                "scheduled_update",
                "revoke",
              ].map((x) => Type.Literal(x)),
            ),
            fileId: Type.Optional(Type.String()),
            updatedAt: Type.Optional(Type.Number()),
            filename: Type.Optional(Type.String()),
            content: Type.Optional(Type.String()),
            shareId: Type.Optional(Type.String()),
            jobId: Type.Optional(Type.String()),
          },
          { additionalProperties: false },
        ),
        async execute(call: string, args: Record<string, unknown>) {
          const { action, shareId, filename, content, jobId } = args;
          let job: string | undefined;
          if (action === "scheduled_update") {
            if (
              !auto ||
              typeof auto !== "object" ||
              !("jobId" in auto) ||
              typeof auto.jobId !== "string" ||
              !("assertCurrent" in auto) ||
              typeof auto.assertCurrent !== "function" ||
              jobId !== undefined
            ) {
              throw new Error("Active automation required");
            }
            auto.assertCurrent();
            job = auto.jobId;
          } else {
            const key = fingerprint(ctx.runId ?? "", call, session.binding, args);
            const expiry = approved.get(key);
            approved.delete(key);
            if (auto || !expiry || expiry < Date.now()) {
              throw new Error("Explicit approval required");
            }
          }
          ctx.assertInvocationCurrent?.();
          if (action === "list") {
            return jsonResult({ shares: (await shareRequest(session, "GET")).items });
          }
          if ((action === "authorize" || action === "unassign") && typeof shareId === "string") {
            if (
              action === "authorize" &&
              (typeof jobId !== "string" || !/^[a-f0-9-]{36}$/i.test(jobId))
            ) {
              throw new Error("Provide the automation ID");
            }
            const {
              items: [share],
            } = await shareRequest(
              session,
              "PATCH",
              shareId,
              undefined,
              action === "authorize" ? String(jobId) : "none",
            );
            return jsonResult({ share });
          }
          if (action === "revoke" && typeof shareId === "string") {
            await shareRequest(session, "DELETE", shareId);
            return jsonResult({ revoked: true });
          }
          if (action === "publish_file") {
            if (
              !vault ||
              typeof args.fileId !== "string" ||
              content !== undefined ||
              jobId !== undefined
            ) {
              throw new Error("Provide a vault file and authorize scheduled updates separately");
            }
            const file = await vault.getFile(args.fileId);
            if (
              !file ||
              file.state !== "active" ||
              file.sensitivity !== "normal" ||
              file.displayName !== filename ||
              file.updatedAt !== args.updatedAt
            ) {
              throw new Error("File unavailable or changed. Verify it again before sharing.");
            }
            const result = await shareVaultFile(
              vault.service,
              vault.principal,
              args.fileId,
              {
                action: "publish",
                name: filename,
                contentHash: file.contentHash,
                shareId: shareId ?? null,
              },
              session,
            );
            return jsonResult({ share: result.item });
          }
          if (
            typeof content !== "string" ||
            !content.trim() ||
            Buffer.byteLength(content) > 20 * 1024 * 1024
          ) {
            throw new Error("Provide text content up to 20 MiB");
          }
          const grant = typeof jobId === "string" ? jobId : undefined;
          if (
            action === "publish" &&
            typeof filename === "string" &&
            /\.(?:html?|txt|md|csv)$/i.test(filename)
          ) {
            const source =
              chatSharePrefix(ctx.sessionKey || ctx.sessionId || ctx.runId || call) +
              sha256Hex(canonicalJson([filename, content]));
            const existing = (await shareRequest(session, "GET")).items.find(
              (row) => row.source === source,
            );
            if (existing) {
              return jsonResult({ share: existing, reused: true });
            }
            const {
              items: [item],
            } = await shareRequest(session, "POST", undefined, {
              source,
              name: filename,
              bytes: Buffer.from(content),
              grant,
            });
            return jsonResult({ share: item });
          }
          if ((action === "update" || job) && typeof shareId === "string") {
            const item = (await shareRequest(session, "GET")).items.find(
              (row) => row.id === shareId,
            );
            if (
              !item ||
              !/(?:\.html?|\.txt|\.csv|\.md)$/i.test(item.name) ||
              (job && item.jobId !== job)
            ) {
              throw new Error("Share not authorized");
            }
            const {
              items: [saved],
            } = await shareRequest(session, "PUT", shareId, {
              source: item.source,
              name: item.name,
              bytes: Buffer.from(content),
              grant,
              job,
            });
            return jsonResult({ share: saved });
          }
          throw new Error("Invalid share request");
        },
      };
    },
    { names: [name] },
  );
}
