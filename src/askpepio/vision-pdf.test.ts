import { expect, it } from "vitest";
import { saveMediaBuffer } from "../media/store.js";
import { withOpenClawTestState } from "../test-utils/openclaw-test-state.js";
import { prepareVisionPdfs } from "./vision-pdf.js";

it("sends each original once on the current user message and never reads caller paths or quotes", async () => {
  await withOpenClawTestState({ label: "pdf-projection" }, async () => {
    const bytes = Buffer.from("%PDF-1.7\n%%EOF");
    const saved = await saveMediaBuffer(bytes, "application/pdf", "inbound");
    const pdf = {
      url: "media://inbound/" + saved.id,
      contentType: "application/pdf",
      fileName: "private.pdf",
    };
    const controller = new AbortController();
    const project = await prepareVisionPdfs(
      [
        pdf,
        { ...pdf, source: "quote" },
        { ...pdf, url: "file:///unknown" },
        { ...pdf, url: "https://invalid.example/a.pdf" },
      ],
      bytes.length,
      controller.signal,
    );
    const history = { role: "user", content: "prior" };
    const image = { type: "image_url", image_url: { url: "data:image/png;base64,verified" } };
    const payload = { messages: [history, { role: "user", content: [image] }] };
    project(payload);
    project(payload);
    expect(payload.messages).toEqual([
      history,
      {
        role: "user",
        content: [
          image,
          {
            type: "file",
            file: {
              filename: "document-1.pdf",
              file_data: "data:application/pdf;base64," + bytes.toString("base64"),
            },
          },
        ],
      },
    ]);
    expect(() => project({ messages: [{ role: "system", content: "system" }] })).toThrow(
      "Missing PDF",
    );
    await expect(
      prepareVisionPdfs([pdf, pdf], bytes.length + 1, controller.signal),
    ).rejects.toThrow();
    controller.abort();
    await expect(prepareVisionPdfs([pdf], bytes.length, controller.signal)).rejects.toThrow();
  });
});
