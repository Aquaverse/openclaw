export type XAssertActive = () => void | (() => void) | Promise<void | (() => void)>;

export async function fetchXService(
  host: "api.x.com" | "api.github.com",
  path: string,
  init: RequestInit,
  assertActive?: XAssertActive,
  onDispatch?: () => void,
  billing: "metered" | "standard" = "standard",
): Promise<Response> {
  const url = `https://${host}${path}`;
  const authorize =
    (dispatch: typeof fetch): typeof fetch =>
    async (input, prepared) => {
      const assertCurrent = await assertActive?.();
      prepared?.signal?.throwIfAborted();
      assertCurrent?.();
      onDispatch?.();
      return dispatch(input, prepared);
    };
  const [
    { fetchWithSsrFGuard },
    { responseWithRelease, resolveSystemHttpsProxy, resolveSystemReadProxy },
    { fetchWithRuntimeDispatcher },
  ] = await Promise.all([
    import("openclaw/plugin-sdk/ssrf-runtime"),
    import("openclaw/plugin-sdk/fetch-runtime"),
    import("openclaw/plugin-sdk/runtime-fetch"),
  ]);
  const request = (proxyUrl?: string) =>
    fetchWithSsrFGuard({
      ...(proxyUrl
        ? {
            mode: "trusted_explicit_proxy" as const,
            dispatcherPolicy: {
              mode: "explicit-proxy" as const,
              proxyUrl,
              allowPrivateProxy: true,
            },
          }
        : {}),
      url,
      init,
      capture: false,
      requireHttps: true,
      policy: { hostnameAllowlist: [host] },
      maxRedirects: 0,
      fetchImpl: authorize(fetchWithRuntimeDispatcher),
    });
  // A dropped metered response still incurs the reservation, just as a lost OAuth response can rotate the token.
  const singleAttempt =
    billing === "metered" || (host === "api.x.com" && path === "/2/oauth2/token");
  const proxy = singleAttempt ? await resolveSystemHttpsProxy(url, init.signal) : undefined;
  const guarded = await request(proxy).catch(async (error: unknown) => {
    const retryProxy = singleAttempt ? undefined : await resolveSystemReadProxy(error, url, init);
    if (!retryProxy) {
      throw error;
    }
    return request(retryProxy);
  });
  // Activity streams retain the pinned dispatcher until their bodies are consumed.
  return responseWithRelease(guarded.response, guarded.release);
}
