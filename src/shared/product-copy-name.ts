/** Ask Pepio uses a spaced window title and a compact brand in product copy. */
export function productCopyName(displayName: string): string {
  return displayName === "Ask Pepio" ? "AskPepio" : displayName;
}
