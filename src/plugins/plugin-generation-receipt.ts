import { createHash, type Hash } from "node:crypto";
import type fs from "node:fs";
import { StringDecoder } from "node:string_decoder";
import {
  createRootFileOpenBatchSync,
  type RootFileOpenBatchSync,
} from "@openclaw/fs-safe/advanced";
import { getPluginGenerationMetrics } from "./plugin-generation-metrics.js";
import { drainPluginGenerationSteps } from "./plugin-generation-steps.js";
import { hashPluginSourceFile } from "./plugin-source-file.js";
import type { PluginCapturedSourceFact as PluginSourceContent } from "./plugin-source-verification.js";

type PluginGenerationReceipt = { signature: string; sourceDigest: string };
type PluginReceiptFile = {
  target: string;
  boundary: string;
  sizeBytes: number;
  native: boolean;
  cloneStat?: fs.BigIntStats;
  onContent: (fact: PluginSourceContent) => void;
  onSource?: (source: string) => void;
  content?: PluginSourceContent;
};

/** Reuse the initial raw-byte receipt only when its complete ordered inputs still match. */
export function createPluginGenerationReceipt(prepared?: PluginGenerationReceipt) {
  const events: Array<string | PluginReceiptFile> = [];
  let finished: PluginGenerationReceipt | undefined;
  const publishContent = (file: PluginReceiptFile, content: PluginSourceContent) => {
    if (content.sizeBytes !== file.sizeBytes) {
      throw new Error(
        "Plugin source changed while preparing its reload; retry after the edit finishes.",
      );
    }
    if (!file.content) {
      file.content = content;
      file.onContent(content);
    }
  };
  const readContent = (
    file: PluginReceiptFile,
    receipt?: Hash,
    expected = file.content,
    openFile?: RootFileOpenBatchSync["openFile"],
  ) => {
    let decoder: StringDecoder | undefined;
    let source = "";
    const metrics = getPluginGenerationMetrics();
    const started = metrics ? performance.now() : 0;
    const content = hashPluginSourceFile(
      file.target,
      file.boundary,
      receipt,
      file.native ? file.content : undefined,
      openFile,
      file.onSource
        ? (chunk) => {
            if (!decoder && chunk.length === file.sizeBytes) {
              source = chunk.toString("utf8");
            } else {
              decoder ??= new StringDecoder("utf8");
              source += decoder.write(chunk);
            }
          }
        : undefined,
      file.cloneStat,
    );
    if (!file.native && expected && content.contentHash !== expected.contentHash) {
      throw new Error(
        "Plugin source changed while preparing its reload; retry after the edit finishes.",
      );
    }
    if (metrics) {
      metrics.verifyMs += performance.now() - started;
      metrics.receiptFileReads++;
      metrics.receiptReadBytes += content.sizeBytes;
    }
    publishContent(file, content);
    file.onSource?.(source + (decoder?.end() ?? ""));
  };
  const inputSignature = () => {
    if (events.some((event) => typeof event !== "string" && !event.content)) {
      return undefined;
    }
    const signature = createHash("sha256");
    // Batch the same ordered JSON bytes across the native hash boundary.
    let batch = "";
    for (const event of events) {
      batch += JSON.stringify(
        typeof event === "string"
          ? ["marker", event]
          : ["file", event.sizeBytes, event.content!.contentHash],
      );
      if (batch.length >= 16384) {
        signature.update(batch);
        batch = "";
      }
    }
    signature.update(batch);
    return signature.digest("hex");
  };
  return {
    marker(framed: string): void {
      if (!finished) {
        events.push(framed);
      }
    },
    file(
      params: Omit<PluginReceiptFile, "content"> & { prepared?: PluginSourceContent },
      openFile?: RootFileOpenBatchSync["openFile"],
    ): void {
      const { prepared: content, ...input } = params;
      const file: PluginReceiptFile = input;
      if (content) {
        if (finished && !file.native) {
          readContent(file, undefined, content, openFile);
        } else {
          publishContent(file, content);
        }
      } else if (!file.native || finished) {
        readContent(file, undefined, undefined, openFile);
      }
      if (!finished) {
        events.push(file);
      }
    },
    finish(): PluginGenerationReceipt {
      return drainPluginGenerationSteps(this.finishSteps());
    },
    *finishSteps(): Generator<void, PluginGenerationReceipt, void> {
      if (finished) {
        return finished;
      }
      const metrics = getPluginGenerationMetrics();
      if (metrics) {
        metrics.receiptPasses++;
      }
      const signature = inputSignature();
      const receipt =
        signature !== undefined && prepared?.signature === signature
          ? undefined
          : createHash("sha256");
      for (let offset = 0; offset < events.length; offset += 32) {
        let opened: RootFileOpenBatchSync | undefined;
        const openFile: RootFileOpenBatchSync["openFile"] = (options) =>
          (opened ??= createRootFileOpenBatchSync()).openFile(options);
        try {
          const end = Math.min(offset + 32, events.length);
          for (let index = offset; index < end; index++) {
            const event = events[index]!;
            if (typeof event === "string") {
              receipt?.update(event);
            } else if (receipt || !event.content || !event.native) {
              // Copied facts supply bytes, not pathname admission. Recheck ordinary
              // destinations even on a receipt hit; misses also replay native raw bytes.
              readContent(event, receipt, event.content, openFile);
            }
          }
        } finally {
          opened?.close();
        }
        // Release pinned roots before the asynchronous host yields to foreground work.
        yield;
      }
      finished = {
        signature: signature ?? inputSignature()!,
        sourceDigest: receipt ? receipt.digest("hex") : prepared!.sourceDigest,
      };
      events.length = 0;
      return finished;
    },
  };
}
