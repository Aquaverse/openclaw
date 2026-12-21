// Also shipped standalone for the installer's Node/Bun setup script.
export const managedModel = "gpt-6.1-sol";

export function modelContextWindow(entry: Record<string, unknown>) {
  const positive = (value: unknown): value is number =>
    typeof value === "number" && Number.isSafeInteger(value) && value > 0;
  const info = entry.model_info;
  return [
    entry.max_input_tokens,
    info && typeof info === "object" && "max_input_tokens" in info
      ? info.max_input_tokens
      : undefined,
    entry.context_window,
    entry.context_length,
    entry.max_model_len,
  ].find(positive);
}

export async function discoverManagedWindow(
  target: string,
  key: string,
): Promise<number | undefined> {
  const options = {
    headers: { Authorization: `Bearer ${key}` },
    redirect: "error" as const,
    signal: AbortSignal.timeout(5000),
  };
  async function rows(url: string): Promise<Record<string, unknown>[]> {
    const response = await fetch(url, options);
    if (!response.ok) {
      throw new Error("Model discovery failed");
    }
    const body = await response.json();
    return body && typeof body === "object" && "data" in body && Array.isArray(body.data)
      ? body.data
      : [];
  }
  const entry = (await rows(target + "/models")).find((row) => row?.id === managedModel);
  if (!entry) {
    throw new Error("Managed model missing from catalog");
  }
  const listed = modelContextWindow(entry);
  if (listed) {
    return listed;
  }
  const groups = await rows(
    target.replace(/\/v1$/, "") +
      "/model_group/info?model_group=" +
      encodeURIComponent(managedModel),
  );
  const group = groups.find((row) => row?.model_group === managedModel);
  return group ? modelContextWindow(group) : undefined;
}

// Login and live discovery replace only the account provider's allowlist.
export function accountModelPicker<T extends object>(
  provider: string,
  ids: string[],
  entries: Record<string, T>,
) {
  const prefix = provider + "/";
  const others = Object.entries(entries).filter(([ref]) => !ref.startsWith(prefix));
  return Object.fromEntries([
    ...others,
    ...ids.map((id) => [prefix + id, entries[prefix + id] ?? {}] as const),
  ]);
}
