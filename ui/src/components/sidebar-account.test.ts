/* @vitest-environment jsdom */

import { afterEach, expect, it, vi } from "vitest";
import { createDeferred } from "../../../test/helpers/promise.js";
import { createApplicationGatewaySnapshot } from "../test-helpers/application-context-fixtures.ts";
import { gatewayHelloForMethods } from "../test-helpers/gateway-methods.ts";
import { createSidebarAccount } from "./sidebar-account.ts";

afterEach(() => vi.unstubAllGlobals());

it("shares one in-flight email read and ignores a previous account's late response", async () => {
  const response = (email: string) =>
    new Response(null, {
      status: 204,
      headers: { "X-AskPepio-Logout": "available", "X-AskPepio-Email": encodeURIComponent(email) },
    });
  const first = createDeferred<Response>();
  const request = vi
    .fn()
    .mockReturnValueOnce(first.promise)
    .mockResolvedValue(response("b@example.org"));
  vi.stubGlobal("fetch", request);
  const publish = vi.fn();
  const account = createSidebarAccount(publish);
  const connected = () =>
    createApplicationGatewaySnapshot({ phase: "connected", hello: gatewayHelloForMethods([]) });
  const a = connected();
  account.sync(a);
  account.sync(a, true);
  expect(request).toHaveBeenCalledTimes(1);
  const b = connected();
  account.sync(b);
  await vi.waitFor(() => expect(publish).toHaveBeenLastCalledWith("b@example.org"));
  first.resolve(response("a@example.org"));
  await first.promise;
  expect(publish).not.toHaveBeenCalledWith("a@example.org");
  account.sync(b, true);
  expect(request).toHaveBeenCalledTimes(2);
  account.sync(undefined);
  expect(publish).toHaveBeenLastCalledWith(null);
});
