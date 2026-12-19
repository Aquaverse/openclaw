import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { loadPluginManifest } from "../plugins/manifest.js";
import { setPluginToolMeta } from "../plugins/tool-metadata.js";
import { createOpenClawCodingTools } from "./agent-tools.js";
import { fakeTool } from "./test-helpers/fake-tool.js";
import "./test-helpers/fast-coding-tools.js";

// mock-isolation: replace external operations, retaining actual assembly and turn policy.
vi.mock("./openclaw-tools.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./openclaw-tools.js")>()),
  createOpenClawTools: () => {
    const tools = ["automations", "message"].map((name) => fakeTool(name, name));
    for (const pluginId of ["google-workspace", "imap", "outlook-mail"]) {
      const loaded = loadPluginManifest(join(process.cwd(), "extensions", pluginId));
      if (!loaded.ok) {
        throw new Error(loaded.error);
      }
      for (const name of loaded.manifest.contracts?.tools ?? []) {
        const tool = fakeTool(name, name);
        setPluginToolMeta(tool, {
          pluginId,
          optional: false,
          sideEffecting: loaded.manifest.toolMetadata?.[name]?.sideEffecting === true,
        });
        tools.push(tool);
      }
    }
    return tools;
  },
}));

it("rejects writes before execution, keeps reads and restores access on the next normal turn", async () => {
  const forMode = (mode: "read-only" | "guarded") => {
    const tools = createOpenClawCodingTools({
      senderIsOwner: true,
      sessionPermissionPolicy: { mode, root: process.cwd() },
    });
    return (name: string, action?: string) =>
      tools.find((t) => t.name === name)!.execute("call", { action });
  };
  const limited = forMode("read-only");
  for (const action of ["add", "update", "remove", "run", "wake", "bind"]) {
    expect((await limited("automations", action)).details).toMatchObject({ gated: true });
  }
  for (const action of ["list", "get", "runs", "status"]) {
    expect((await limited("automations", action)).details).toMatchObject({ name: "automations" });
  }
  expect((await limited("message", "send")).details).toMatchObject({ gated: true });
  expect((await limited("message", "read")).details).toMatchObject({ name: "message" });
  for (const name of [
    "google_drive_file_delete",
    "google_docs_document_update",
    "google_sheets_values_clear",
    "outlook_mail_reply",
    "gmail_send",
    "email_send",
  ]) {
    expect((await limited(name)).details).toMatchObject({ gated: true });
  }
  const normal = forMode("guarded");
  expect((await normal("automations", "add")).details).toMatchObject({ name: "automations" });
  for (const provider of ["gmail", "email"]) {
    expect((await limited(provider + "_draft")).details).toMatchObject({ gated: true });
    expect((await limited(provider + "_search")).details).toMatchObject({
      name: provider + "_search",
    });
    expect((await normal(provider + "_draft")).details).toMatchObject({
      name: provider + "_draft",
    });
  }
});
