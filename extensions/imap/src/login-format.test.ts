import { once } from "node:events";
import { createServer } from "node:net";
import { createInterface } from "node:readline";
import { assert, expect, it } from "vitest";
import { resolveImapConfig } from "./config.js";
import { testEmailConnection } from "./mail-client.js";

it.each(["alex", "alex@example.test"])(
  "authenticates with the exact configured login %s",
  async (user) => {
    const host = "127.0.0.1";
    let authenticated = false;
    const server = createServer((socket) => {
      socket.write("* OK test mailbox ready\r\n");
      createInterface({ input: socket }).on("line", (line) => {
        const [tag, command, login] = line.split(" ");
        switch (command) {
          case "CAPABILITY":
            socket.write("* CAPABILITY IMAP4rev1\r\n");
            break;
          case "LOGIN":
            if (login?.replace(/^"|"$/g, "") !== user) {
              socket.write(`${tag} NO [AUTHENTICATIONFAILED] login rejected\r\n`);
              return;
            }
            authenticated = true;
            break;
          case "LIST":
          case "LSUB":
            socket.write(`* ${command} () "/" "INBOX"\r\n`);
            break;
          case "EXAMINE":
            socket.write("* FLAGS (\\Seen)\r\n* 0 EXISTS\r\n* OK [UIDVALIDITY 7] stable\r\n");
            break;
          default:
            socket.write(`${tag} BAD unsupported command\r\n`);
            return;
        }
        socket.write(`${tag} OK completed\r\n`);
      });
    });
    server.listen(0, host);
    try {
      await once(server, "listening");
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        throw new Error("No local IMAP listener");
      }
      const account = resolveImapConfig({
        accounts: {
          inbox: {
            host,
            port: addr.port,
            secure: false,
            email: "alex@example.test",
            user,
            password: "fixture",
          },
        },
      }).accounts.inbox;
      assert(account);
      await expect(testEmailConnection(account, "imap")).resolves.toEqual({ imap: "ok" });
      expect(authenticated).toBe(true);
    } finally {
      server.close();
    }
  },
);
