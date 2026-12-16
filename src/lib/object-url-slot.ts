/**
 * A single object-URL holder. Each slot owns at most one URL, so replacing or
 * clearing it never touches URLs owned by other slots.
 *
 * Framework-free: `create` and `revoke` are injected (normally
 * URL.createObjectURL / URL.revokeObjectURL, supplied by the hook).
 */
export type ObjectUrlSlot = {
  /** Revokes this slot's previous URL (if any), then creates and stores a new one. */
  set(file: Blob): string;
  /** Revokes this slot's URL (if any) and returns the slot to null. */
  clear(): void;
  current(): string | null;
  /** Same as clear(); call on unmount. */
  dispose(): void;
};

export function createObjectUrlSlot({
  create,
  revoke,
}: {
  create: (file: Blob) => string;
  revoke: (url: string) => void;
}): ObjectUrlSlot {
  let url: string | null = null;

  const clear = () => {
    if (url === null) return;
    const previous = url;
    url = null;
    revoke(previous);
  };

  return {
    set(file) {
      clear();
      url = create(file);
      return url;
    },
    clear,
    current: () => url,
    dispose: clear,
  };
}
