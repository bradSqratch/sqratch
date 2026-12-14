/**
 * Client-side save queue for lesson progress. Framework-free so it can be tested with fake timers.
 *
 * Guarantees:
 *  - one request in flight at a time; a save that arrives meanwhile is queued, never dropped;
 *  - "progress" saves are coalesced (the latest position per lesson wins) and are not retried,
 *    because the next tick replaces them;
 *  - "started" and "completed" saves are delivered once per lesson, queued behind or ahead of
 *    progress, and retried a bounded number of times on transient failures only;
 *  - a pending completion is sent before anything else;
 *  - success is reported only after the request really succeeded, so callers mark a completion
 *    "sent" from `onSaved`, never when they enqueue.
 *
 * Items carry their own lesson id, so a save for a lesson the viewer has already left is still
 * delivered; the listener decides whether the result is still relevant.
 */
export type LessonSaveKind = "started" | "progress" | "completed";

export type LessonSaveItem = {
  lessonId: string;
  kind: LessonSaveKind;
  seconds: number;
  duration?: number;
  eventName: "lesson_started" | "lesson_progress" | "lesson_completed";
  isCompleted: boolean;
};

type Queued = LessonSaveItem & { attempts: number };

export type LessonProgressSaverDeps<R> = {
  send: (item: LessonSaveItem) => Promise<R>;
  /** Network failures, 5xx, 408 and 429 are transient; any other 4xx is a definite rejection. */
  isRetryable: (error: unknown) => boolean;
  schedule: (run: () => void, delayMs: number) => void;
  onSaved?: (item: LessonSaveItem, result: R) => void;
  onGiveUp?: (item: LessonSaveItem, error: unknown) => void;
  /** Delays before each retry; its length bounds the retries of a completion. */
  backoffMs?: readonly number[];
};

const DEFAULT_BACKOFF_MS = [1000, 2000, 4000] as const;

export function createLessonProgressSaver<R>(deps: LessonProgressSaverDeps<R>) {
  const backoff = deps.backoffMs ?? DEFAULT_BACKOFF_MS;
  // Retries allowed per kind: completion uses the full budget, started one fewer, progress none.
  const retriesFor = (kind: LessonSaveKind) =>
    kind === "completed" ? backoff.length : kind === "started" ? Math.max(0, backoff.length - 1) : 0;

  const keyOf = (item: Pick<LessonSaveItem, "lessonId" | "kind">) => `${item.kind}:${item.lessonId}`;
  const pending = new Map<string, Queued>();
  // Saves waiting out a retry delay; kept here so `flush` can send them when the page is leaving.
  const waiting = new Map<string, Queued>();
  // Completion and started saves that are pending, in flight or waiting to retry: enqueuing the
  // same one again is a no-op until it succeeds or gives up.
  const reserved = new Set<string>();
  let inFlight: Queued | null = null;

  function nextPending(): Queued | null {
    for (const item of pending.values()) if (item.kind === "completed") return item;
    for (const item of pending.values()) return item;
    return null;
  }

  function pump() {
    if (inFlight) return;
    const item = nextPending();
    if (!item) return;
    pending.delete(keyOf(item));
    inFlight = item;
    deps
      .send(item)
      .then(
        (result) => {
          inFlight = null;
          if (item.kind !== "progress") reserved.delete(keyOf(item));
          deps.onSaved?.(item, result);
        },
        (error: unknown) => {
          inFlight = null;
          const retryIndex = item.attempts; // number of retries already used
          if (deps.isRetryable(error) && retryIndex < retriesFor(item.kind)) {
            const retry: Queued = { ...item, attempts: item.attempts + 1 };
            waiting.set(keyOf(retry), retry);
            deps.schedule(() => {
              // `flush` may already have taken this save.
              if (!waiting.delete(keyOf(retry))) return;
              pending.set(keyOf(retry), retry);
              pump();
            }, backoff[Math.min(retryIndex, backoff.length - 1)]);
          } else {
            if (item.kind !== "progress") reserved.delete(keyOf(item));
            deps.onGiveUp?.(item, error);
          }
        },
      )
      .finally(pump);
  }

  return {
    /** Returns false when an identical completion/started save is already pending. */
    enqueue(item: LessonSaveItem): boolean {
      const key = keyOf(item);
      if (item.kind !== "progress") {
        if (reserved.has(key)) return false;
        reserved.add(key);
      }
      // A progress save replaces any older queued progress for the same lesson.
      pending.set(key, { ...item, attempts: 0 });
      pump();
      return true;
    },
    /**
     * The page is going away (tab closed, navigated away, backgrounded): send every completion
     * that is still queued or waiting to retry right now, in parallel, instead of leaving it in
     * memory. The send callback is expected to use `keepalive`. The request already in flight
     * was started the same way and needs nothing.
     */
    flush(): void {
      const items = [...pending.values(), ...waiting.values()].filter((item) => item.kind === "completed");
      for (const item of items) {
        const key = keyOf(item);
        pending.delete(key);
        waiting.delete(key);
        deps.send(item).then(
          (result) => {
            reserved.delete(key);
            deps.onSaved?.(item, result);
          },
          (error: unknown) => {
            reserved.delete(key);
            deps.onGiveUp?.(item, error);
          },
        );
      }
    },
    /** Test and diagnostics helper. */
    snapshot() {
      return { pending: pending.size, waiting: waiting.size, inFlight: inFlight !== null, reserved: reserved.size };
    },
  };
}

/** Transient = worth retrying. Anything the server definitively rejected (4xx) is not, except 408/429. */
export function isRetryableSaveError(error: unknown): boolean {
  const status =
    typeof error === "object" && error !== null && "status" in error
      ? (error as { status: number | null }).status
      : null;
  if (status === null || status === undefined) return true; // network failure or unknown
  if (status === 408 || status === 429) return true;
  return !(status >= 400 && status < 500);
}
