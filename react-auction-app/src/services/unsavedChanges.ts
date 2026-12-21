/**
 * App-wide registry of editors that hold unsaved changes, so navigation that unmounts them (admin tabs, routes)
 * can ask for confirmation first. Editors register through {@link useUnsavedChanges}.
 */
const editors = new Map<string, string>();

export const unsavedChanges = {
  /** Marks `key` as having unsaved changes described by `label`; pass `false` to clear it. */
  set(key: string, label: string | false): void {
    if (label) editors.set(key, label);
    else editors.delete(key);
  },
  /** Human-readable names of every editor with unsaved changes, in registration order. */
  labels(): string[] {
    return [...editors.values()];
  },
};
