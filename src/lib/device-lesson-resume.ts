const PREFIX = "sqratch:lesson-resume:";
export const DEVICE_RESUME_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_ENTRIES = 100;

type ResumeRecord = { media: string; seconds: number; at: number };

function parseRecord(raw: string | null, now: number): ResumeRecord | null {
  try {
    const record = raw ? JSON.parse(raw) : null;
    return record && typeof record.media === "string" &&
      Number.isFinite(record.seconds) && record.seconds >= 0 &&
      Number.isFinite(record.at) && record.at <= now && now - record.at < DEVICE_RESUME_TTL_MS
      ? record
      : null;
  } catch {
    return null;
  }
}

/** The key is an opaque per-viewer lesson scope. Media is a fingerprint of the stored asset. */
export function openDeviceLessonResume(
  scope: { namespace: string; media: string },
  storage: Storage,
  now = Date.now,
) {
  const key = PREFIX + scope.namespace;
  let lastRead: string | null;
  let position: number | null;
  const encode = (seconds: number) => JSON.stringify({
    media: scope.media,
    seconds,
    at: now(),
    revision: crypto.randomUUID(),
  });
  try {
    const valid = [];
    for (let i = 0; i < storage.length; i += 1) {
      const entryKey = storage.key(i);
      if (entryKey?.startsWith(PREFIX)) {
        valid.push({ key: entryKey, entry: parseRecord(storage.getItem(entryKey), now()) });
      }
    }
    const otherEntries = valid
      .filter((item) => item.entry && item.key !== key)
      .sort((a, b) => b.entry!.at - a.entry!.at);
    const retained = new Set([key, ...otherEntries.slice(0, MAX_ENTRIES - 1).map((item) => item.key)]);
    for (const item of valid) {
      if (!item.entry || !retained.has(item.key)) storage.removeItem(item.key);
    }
    lastRead = storage.getItem(key);
    const saved = parseRecord(lastRead, now());
    position = saved ? (saved.media === scope.media ? saved.seconds : 0) : null;
    if (saved && saved.media !== scope.media) {
      lastRead = encode(0);
      storage.setItem(key, lastRead);
    }
  } catch {
    return null;
  }

  return {
    get position() { return position; },
    /** A new Play deliberately takes over from older playback of the same media. */
    begin() {
      try {
        const current = storage.getItem(key);
        const saved = parseRecord(current, now());
        if (saved && saved.media !== scope.media) return;
        const next = encode(saved?.seconds ?? position ?? 0);
        storage.setItem(key, next);
        lastRead = next;
      } catch { /* storage may become unavailable */ }
    },
    write(seconds: number, explicit = false) {
      if (!Number.isFinite(seconds) || seconds < 0) return;
      try {
        // An already-playing tab must not overwrite a newer choice made in another tab.
        const current = storage.getItem(key);
        if (!explicit && current !== lastRead) return;
        const saved = parseRecord(current, now());
        if (saved && saved.media !== scope.media) return;
        const next = encode(seconds);
        storage.setItem(key, next);
        lastRead = next;
        position = seconds;
      } catch { /* use server progress when local storage is blocked */ }
    },
  };
}
