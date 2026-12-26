const reloadGuards = new Set<{ canReload: () => boolean; onBlocked: () => void }>();

// Memory-only work can outlive an update or document probe. Its lifecycle owner
// must approve automatic reloads; manual attempts also explain the blocked action.
export function registerControlUiReloadGuard(
  canReload: () => boolean,
  onBlocked: () => void,
): () => void {
  const guard = { canReload, onBlocked };
  reloadGuards.add(guard);
  return () => void reloadGuards.delete(guard);
}

export function canReloadControlUiDocument(reportBlock = false): boolean {
  const blocked = [...reloadGuards].find((guard) => !guard.canReload());
  if (blocked && reportBlock) {
    blocked.onBlocked();
  }
  return !blocked;
}

// The last-resort desktop reload also covers plugin forms outside Solid.
// Inspect live values only at escalation, including unfocused and programmatically filled fields.
export function hasPendingDocumentInput(doc: Document): boolean {
  if (
    doc.documentElement.matches(
      'html:has(dialog[open], [role="dialog"], [contenteditable="true"]:not(:empty))',
    )
  ) {
    return true;
  }
  for (const field of doc.getElementsByTagName("textarea")) {
    if (field.value) {
      return true;
    }
  }
  for (const field of doc.getElementsByTagName("input")) {
    if (field.type === "file" && (field.value || field.files?.length)) {
      return true;
    }
  }
  return false;
}
