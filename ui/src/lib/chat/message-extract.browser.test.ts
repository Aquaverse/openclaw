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

it.each([
  ["report.pdf", "application/pdf"],
  ["photo.png", "image/png"],
  ["notes.txt", "text/plain"],
  ["document.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
  ["archive.zip", "application/zip"],
] as const)("prefers the durable URL over a runtime-local path for %s", (fileName, contentType) => {
  expect(
    readTranscriptMediaEntries({
      role: "user",
      __openclaw: {
        media: [
          {
            path: `/Users/someone/Downloads/${fileName}`,
            url: `media://inbound/${fileName}`,
            contentType,
          },
        ],
      },
    }),
  ).toEqual([
    {
      factIndex: 0,
      path: `media://inbound/${fileName}`,
      mediaType: contentType,
      fileName: undefined,
    },
  ]);
});
