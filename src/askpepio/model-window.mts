// Also shipped standalone for the installer's Node/Bun setup script.
export const managedModel = "gpt-6.1-sol";
export const offlineWindow = 256_000;

export async function discoverManagedWindow(target: string, key: string): Promise<number> {
  const options = {
    headers: { Authorization: `Bearer ${key}` },
    redirect: "error" as const,
    signal: AbortSignal.timeout(5000),
  };
  async function rows(url: string): Promise<Record<string, unknown>[]> {
    const response = await fetch(url, options);
    if (!response.ok) throw Error("Model discovery failed");
    const body = await response.json();
    return Array.isArray(body?.data) ? body.data : [];
  }
  const positive = (value: unknown): value is number =>
    typeof value === "number" && Number.isSafeInteger(value) && value > 0;
  const entry = (await rows(target + "/models")).find((row) => row?.id === managedModel);
  if (!entry) throw Error("Managed model missing from catalog");
  const info = entry.model_info;
  const listed = [
    entry.max_input_tokens,
    info && typeof info === "object" && "max_input_tokens" in info
      ? info.max_input_tokens
      : undefined,
    entry.context_window,
    entry.context_length,
    entry.max_model_len,
  ].find(positive);
  if (listed) return listed;
  const groups = await rows(
    target.replace(/\/v1$/, "") +
      "/model_group/info?model_group=" +
      encodeURIComponent(managedModel),
  );
  const group = groups.find((row) => row?.model_group === managedModel);
  return positive(group?.max_input_tokens) ? group.max_input_tokens : offlineWindow;
}
