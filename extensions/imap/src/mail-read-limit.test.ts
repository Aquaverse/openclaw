import { assert, expect, it } from "vitest";
import { resolveImapConfig } from "./config.js";
import { readEmail } from "./mail-client.js";
import { ScriptedImapServer } from "./watcher.test-support.js";

it("bounds IMAP reads and survives a server that ignores the partial fetch", async () => {
  const server = new ScriptedImapServer();
  const port = await server.listen();
  try {
    const account = resolveImapConfig({
      accounts: {
        inbox: {
          host: "127.0.0.1",
          port,
          secure: false,
          user: "reader@example.com",
          password: "fixture-password",
        },
      },
    }).accounts.inbox;
    assert(account);
    server.messages.push(
      { uid: 1, raw: "Subject: partial\r\n\r\ntext", reportedSize: 16_189_303 },
      { uid: 2, raw: "x".repeat(1_048_577) },
      { uid: 3, raw: "x".repeat(1_056_769) },
      { uid: 4, raw: "Subject: normal\r\n\r\nintact" },
    );
    await expect(readEmail(account, 1)).rejects.toThrow("1 MB read limit");
    await expect(readEmail(account, 2)).rejects.toThrow("1 MB read limit");
    await expect(readEmail(account, 3)).rejects.toThrow();
    await expect(readEmail(account, 4)).resolves.toMatchObject({
      subject: "normal",
      text: "intact",
    });
    const reads = server.commands.filter((line) => line.includes("UID FETCH"));
    expect(reads).toHaveLength(4);
    for (const line of reads) {
      expect(line).toContain("BODY.PEEK[]<0.1048577>");
    }
  } finally {
    await server.close();
  }
});
