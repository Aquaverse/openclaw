import { channel } from "node:diagnostics_channel";
import { once } from "node:events";
import { expect, it, vi } from "vitest";
import {
  awaitGateBeforeSettlement,
  createDeferred,
  nextEventLoopTurn,
} from "../../test/helpers/promise.js";
import * as runtimeCompiler from "../plugins/runtime-compiler.js";
import { drainGlobalSingletonLifecycleState } from "../shared/global-singleton.js";
import { listControlUiPluginCatalog } from "./control-ui-plugin-assets.js";

export function registerPluginCompilerLifecycleTests(
  activateFixture: () => { write(name: string, source: string): void },
) {
  function activateWithImport() {
    const fixture = activateFixture();
    fixture.write("chunk.js", "export const value = 1;");
    fixture.write("index.js", "export * from './chunk.js';");
  }
  it("serves the bundled desktop entry without compiling speculative preload hints", async () => {
    activateWithImport();
    vi.stubEnv("OPENCLAW_LAUNCHD_LABEL", "ai.pepio");
    const compile = runtimeCompiler.createPluginBrowserCompiler;
    const imports = vi.fn(async () => []);
    const gate = vi
      .spyOn(runtimeCompiler, "createPluginBrowserCompiler")
      .mockImplementationOnce(() => ({ ...compile(), imports }));
    try {
      const catalog = await listControlUiPluginCatalog();
      expect(catalog.plugins[0]?.imports).toEqual([]);
      expect(imports).not.toHaveBeenCalled();
    } finally {
      gate.mockRestore();
      vi.unstubAllEnvs();
    }
  });
  it.each([false, true])(
    "skips compiler for a leaf entry (unreferenced chunk: %s)",
    async (extra) => {
      const fixture = activateFixture();
      if (extra) {
        fixture.write("index.js", 'import "external"; export * from "other";');
        fixture.write("lazy.js", "export default 2;");
      }
      const compile = runtimeCompiler.createPluginBrowserCompiler;
      const imports = vi.fn(async () => []);
      const gate = vi
        .spyOn(runtimeCompiler, "createPluginBrowserCompiler")
        .mockImplementationOnce(() => ({ ...compile(), imports }));
      try {
        const catalog = await listControlUiPluginCatalog();
        expect(catalog.plugins[0]?.imports).toEqual([]);
        expect(imports).not.toHaveBeenCalled();
      } finally {
        gate.mockRestore();
      }
    },
  );

  it("joins admitted browser compilation before registry shutdown settles", async () => {
    activateWithImport();
    const entered = createDeferred();
    const resume = createDeferred();
    const compile = runtimeCompiler.createPluginBrowserCompiler;
    const gate = vi
      .spyOn(runtimeCompiler, "createPluginBrowserCompiler")
      .mockImplementationOnce(() => {
        const owner = compile();
        return {
          ...owner,
          async imports(source) {
            entered.resolve();
            await resume.promise;
            return owner.imports(source);
          },
        };
      });
    const catalog = listControlUiPluginCatalog();
    let closing: Promise<void> | undefined;
    try {
      await awaitGateBeforeSettlement(entered.promise, catalog, "catalog skipped compilation");
      closing = drainGlobalSingletonLifecycleState("plugin-registry");
      await awaitGateBeforeSettlement(
        nextEventLoopTurn(),
        closing,
        "registry shutdown skipped admitted compilation",
      );
      resume.resolve();
      await Promise.all([catalog, closing]);
    } finally {
      resume.resolve();
      await Promise.allSettled([catalog, closing]);
      gate.mockRestore();
    }
  });

  it("retains a failed compiler close for registry shutdown after the catalog request settles", async () => {
    activateWithImport();
    let host: import("node:child_process").ChildProcess | undefined;
    const spawns = channel("child_process");
    const capture = (message: unknown) => {
      // SAFETY: Node publishes the newly created ChildProcess on this diagnostic channel.
      host = (message as { process: typeof host }).process;
    };
    spawns.subscribe(capture);
    const create = runtimeCompiler.createPluginBrowserCompiler;
    const compiler = vi
      .spyOn(runtimeCompiler, "createPluginBrowserCompiler")
      .mockImplementationOnce(() => {
        const owner = create();
        return {
          ...owner,
          async imports(source) {
            const imports = await owner.imports(source);
            const closed = once(host!, "close");
            host!.kill("SIGKILL");
            await closed;
            return imports;
          },
        };
      });
    try {
      await expect(listControlUiPluginCatalog()).rejects.toThrow(
        "Browser compiler did not close cleanly",
      );
      await listControlUiPluginCatalog();
      await expect(drainGlobalSingletonLifecycleState("plugin-registry")).rejects.toThrow(
        "Failed to reset",
      );
    } finally {
      spawns.unsubscribe(capture);
      compiler.mockRestore();
      delete runtimeCompiler.catalogOperations.failure;
    }
  });
}
