import { expect, it } from "vitest";
import { readTranscriptMediaEntries } from "./message-extract.ts";

it("reads persisted media through the browser transcript entry point", () => {
  expect(
    readTranscriptMediaEntries({
      role: "user",
      __openclaw: {
        media: [{ path: "/synthetic/attachment.png", contentType: "image/png" }],
      },
    }),
  ).toEqual([
    {
      factIndex: 0,
      path: "/synthetic/attachment.png",
      mediaType: "image/png",
      fileName: undefined,
    },
  ]);
});

it("prefers the durable URL when a media fact also carries a runtime-local path", () => {
  expect(
    readTranscriptMediaEntries({
      role: "user",
      __openclaw: {
        media: [
          {
            path: "/Users/someone/Downloads/report.pdf",
            url: "media://inbound/report.pdf",
            contentType: "application/pdf",
          },
        ],
      },
    }),
  ).toEqual([
    {
      factIndex: 0,
      path: "media://inbound/report.pdf",
      mediaType: "application/pdf",
      fileName: undefined,
    },
  ]);
});
