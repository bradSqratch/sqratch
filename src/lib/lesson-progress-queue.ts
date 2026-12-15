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
 *    "sent" from `onSaved`, never when they enqueue;
 *  - a request that never settles times out (when `timeoutMs` is set) so it cannot block later
 *    saves; a late success after a timeout is still honoured exactly once;
 *  - hiding the page sends pending completions with `flush`, but a recoverable failure there only
 *    defers the completion: `resume` (page visible again) puts it back in the queue. Giving up
 *    happens only after the bounded retries are used, and `retry` then re-queues it by hand;
 *  - a save is tied to the viewer key it was requested under (the player passes the server-issued
 *    viewer tag, which identifies the individual member or guest session). It is never sent under
 *    a different viewer: if the page's key changed, or the server answers that the viewer changed
 *    (`LessonSaveViewerChangedError`), the save is HELD, not dropped and not retried on a timer.
 *    Every other queued save of that viewer is held with it and new ones are not sent, until the
 *    viewer retries by hand. A retry still carries the original key, so the server accepts it only
 *    if the original viewer is back; under another account it is refused again and never replayed.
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
  /** Who asked for the save. A save is never delivered under a different viewer. */
  viewerKey?: string;
};

type Queued = LessonSaveItem & { attempts: number; deliveryId: number };

/** Raised when a request does not settle within `timeoutMs`; transient (no HTTP status). */
export class LessonSaveTimeoutError extends Error {
  readonly status = null;
  constructor() {
    super("Saving progress timed out.");
    this.name = "LessonSaveTimeoutError";
  }
}

/** Raised when a queued save would be (or was) delivered under a different viewer; never retried. */
export class LessonSaveViewerChangedError extends Error {
  readonly status = 409;
  readonly viewerChanged = true;
  constructor(message = "The viewer changed before this progress could be saved.") {
    super(message);
    this.name = "LessonSaveViewerChangedError";
  }
}

export const isViewerChangedError = (error: unknown): error is LessonSaveViewerChangedError =>
  error instanceof LessonSaveViewerChangedError ||
  (typeof error === "object" && error !== null && (error as { viewerChanged?: unknown }).viewerChanged === true);

export type LessonProgressSaverDeps<R> = {
  /** `signal` aborts when the request times out. */
  send: (item: LessonSaveItem, signal?: AbortSignal) => Promise<R>;
  /** Network failures, 5xx, 408 and 429 are transient; any other 4xx is a definite rejection. */
  isRetryable: (error: unknown) => boolean;
  schedule: (run: () => void, delayMs: number) => void;
  onSaved?: (item: LessonSaveItem, result: R) => void;
  onGiveUp?: (item: LessonSaveItem, error: unknown) => void;
  /** Delays before each retry; its length bounds the retries of a completion. */
  backoffMs?: readonly number[];
  /** Give up waiting on one request after this long. Unset: no timeout. */
  timeoutMs?: number;
  /** Timer used for the request timeout; defaults to `schedule`. */
  setTimer?: (run: () => void, delayMs: number) => void;
  /** The viewer currently on the page; compared with `item.viewerKey` before every delivery. */
  getViewerKey?: () => string | undefined;
};

const DEFAULT_BACKOFF_MS = [1000, 2000, 4000] as const;

export function createLessonProgressSaver<R>(deps: LessonProgressSaverDeps<R>) {
  const backoff = deps.backoffMs ?? DEFAULT_BACKOFF_MS;
  // Retries allowed per kind: completion uses the full budget, started one fewer, progress none.
  const retriesFor = (kind: LessonSaveKind) =>
    kind === "completed" ? backoff.length : kind === "started" ? Math.max(0, backoff.length - 1) : 0;

  const keyOf = (item: Pick<LessonSaveItem, "lessonId" | "kind" | "viewerKey">) =>
    `${item.viewerKey ?? ""}:${item.kind}:${item.lessonId}`;
  const pending = new Map<string, Queued>();
  // Saves waiting out a retry delay; kept here so `flush` can send them when the page is leaving.
  const waiting = new Map<string, Queued>();
  // Saves that failed recoverably while the page was being hidden; `resume` re-queues them.
  const deferred = new Map<string, Queued>();
  // Saves that used every retry; kept so the viewer can retry by hand.
  const failed = new Map<string, Queued>();
  // Viewer keys whose saves are held because the viewer changed. Cleared per viewer by `retry`.
  const blockedViewers = new Set<string>();
  // Completion and started saves that are pending, in flight, waiting or deferred. Maps the key to
  // the delivery that owns it, so a late reply from a superseded delivery cannot clear a newer one.
  const reserved = new Map<string, number>();
  let nextDeliveryId = 1;
  let inFlight: Queued | null = null;
  // False between `flush` (page hidden or closing) and the next `resume`. A flush request that
  // fails after the page is already visible again must go straight back to the queue: nothing
  // would call `resume` a second time.
  let pageVisible = true;

  const isCurrent = (item: Queued) => item.kind === "progress" || reserved.get(keyOf(item)) === item.deliveryId;
  const release = (item: Queued) => {
    if (item.kind !== "progress" && reserved.get(keyOf(item)) === item.deliveryId) reserved.delete(keyOf(item));
  };

  function nextPending(): Queued | null {
    for (const item of pending.values()) if (item.kind === "completed") return item;
    for (const item of pending.values()) return item;
    return null;
  }

  /**
   * The viewer changed. Hold this save (completions and starts stay retryable by hand, progress is
   * dropped because the next tick would replace it), and hold every other save of the same viewer.
   */
  function holdForViewerChange(item: Queued, error: unknown) {
    const viewerKey = item.viewerKey;
    const hold = (queued: Queued, report: boolean) => {
      release(queued);
      if (queued.kind !== "progress") failed.set(keyOf(queued), queued);
      if (report) deps.onGiveUp?.(queued, error);
    };
    hold(item, true);
    if (!viewerKey) return;
    blockedViewers.add(viewerKey);
    for (const map of [pending, waiting, deferred]) {
      for (const [key, other] of [...map.entries()]) {
        if (other.viewerKey !== viewerKey) continue;
        map.delete(key);
        hold(other, true);
      }
    }
  }

  /** True (and the save is held) when a different viewer is now on the page, or this viewer is held. */
  function holdIfViewerChanged(item: Queued): boolean {
    if (!item.viewerKey) return false;
    const changed = deps.getViewerKey ? deps.getViewerKey() !== item.viewerKey : false;
    if (!changed && !blockedViewers.has(item.viewerKey)) return false;
    holdForViewerChange(item, new LessonSaveViewerChangedError());
    return true;
  }

  /**
   * One request with an optional timeout. A request that times out is aborted and reported as a
   * transient failure; if its reply still arrives afterwards and the save is still owed, it is
   * honoured once (the server is idempotent, so the retry that overtook it is harmless).
   */
  function attempt(item: Queued): Promise<R> {
    return new Promise<R>((resolve, reject) => {
      const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
      let settled = false;
      if (deps.timeoutMs && deps.timeoutMs > 0) {
        (deps.setTimer ?? deps.schedule)(() => {
          if (settled) return;
          settled = true;
          controller?.abort();
          reject(new LessonSaveTimeoutError());
        }, deps.timeoutMs);
      }
      deps.send(item, controller?.signal).then(
        (result) => {
          if (settled) {
            honourLateSuccess(item, result);
            return;
          }
          settled = true;
          resolve(result);
        },
        (error: unknown) => {
          if (settled) return;
          settled = true;
          reject(error);
        },
      );
    });
  }

  function honourLateSuccess(item: Queued, result: R) {
    if (item.kind === "progress" || !isCurrent(item)) return;
    const key = keyOf(item);
    reserved.delete(key);
    waiting.delete(key);
    deferred.delete(key);
    failed.delete(key);
    pending.delete(key);
    deps.onSaved?.(item, result);
  }

  function pump() {
    if (inFlight) return;
    const item = nextPending();
    if (!item) return;
    pending.delete(keyOf(item));
    if (holdIfViewerChanged(item)) {
      pump();
      return;
    }
    inFlight = item;
    attempt(item)
      .then(
        (result) => {
          inFlight = null;
          if (!isCurrent(item)) return; // already honoured as a late success
          release(item);
          deps.onSaved?.(item, result);
        },
        (error: unknown) => {
          inFlight = null;
          if (!isCurrent(item)) return;
          if (isViewerChangedError(error)) {
            holdForViewerChange(item, error);
            return;
          }
          const retryIndex = item.attempts; // number of retries already used
          if (deps.isRetryable(error) && retryIndex < retriesFor(item.kind)) {
            const retry: Queued = { ...item, attempts: item.attempts + 1 };
            waiting.set(keyOf(retry), retry);
            deps.schedule(() => {
              // `flush` or `resume` may already have taken this save.
              if (waiting.get(keyOf(retry)) !== retry) return;
              waiting.delete(keyOf(retry));
              pending.set(keyOf(retry), retry);
              pump();
            }, backoff[Math.min(retryIndex, backoff.length - 1)]);
          } else {
            giveUp(item, error);
          }
        },
      )
      .finally(pump);
  }

  function giveUp(item: Queued, error: unknown) {
    release(item);
    if (item.kind !== "progress" && deps.isRetryable(error)) failed.set(keyOf(item), item);
    deps.onGiveUp?.(item, error);
  }

  const api = {
    /** Returns false when an identical completion/started save is already pending. */
    enqueue(item: LessonSaveItem): boolean {
      const key = keyOf(item);
      const deliveryId = nextDeliveryId++;
      if (item.viewerKey && blockedViewers.has(item.viewerKey)) {
        // The viewer changed: keep the work so the original viewer can retry it, but send nothing.
        if (item.kind === "progress") return false;
        if (reserved.has(key) || failed.has(key)) return false;
        failed.set(key, { ...item, attempts: 0, deliveryId });
        return false;
      }
      if (item.kind !== "progress") {
        if (reserved.has(key)) return false;
        reserved.set(key, deliveryId);
        failed.delete(key);
      }
      // A progress save replaces any older queued progress for the same lesson.
      pending.set(key, { ...item, attempts: 0, deliveryId });
      pump();
      return true;
    },
    /**
     * The page is being hidden or closed: send every completion that is still queued or waiting to
     * retry right now, in parallel, instead of leaving it in memory. The send callback is expected
     * to use `keepalive`. The request already in flight was started the same way and needs nothing.
     *
     * A transient failure here does not give up: the page may just have been backgrounded, so the
     * completion is deferred until `resume`. A definite rejection (or the retry budget being used
     * up) is reported as a give-up.
     */
    flush(): void {
      pageVisible = false;
      // Completions already deferred by an earlier hide are sent again too: the page may be closing.
      const items = [...pending.values(), ...waiting.values(), ...deferred.values()].filter(
        (item) => item.kind === "completed",
      );
      for (const item of items) {
        const key = keyOf(item);
        pending.delete(key);
        waiting.delete(key);
        deferred.delete(key);
        if (holdIfViewerChanged(item)) continue;
        attempt(item).then(
          (result) => {
            if (!isCurrent(item)) return;
            release(item);
            deps.onSaved?.(item, result);
          },
          (error: unknown) => {
            if (!isCurrent(item)) return;
            if (isViewerChangedError(error)) {
              holdForViewerChange(item, error);
              return;
            }
            if (deps.isRetryable(error) && item.attempts < retriesFor(item.kind)) {
              const next = { ...item, attempts: item.attempts + 1 };
              if (pageVisible) {
                pending.set(key, next);
                pump();
              } else {
                deferred.set(key, next);
              }
            } else {
              giveUp(item, error);
            }
          },
        );
      }
    },
    /**
     * The page is visible again: bring back completions that were deferred by `flush` or are still
     * waiting out a retry delay (timers are throttled in a background tab), and send them now.
     */
    resume(): void {
      pageVisible = true;
      for (const map of [deferred, waiting]) {
        for (const [key, item] of [...map.entries()]) {
          if (item.kind === "progress") continue;
          map.delete(key);
          pending.set(key, item);
        }
      }
      pump();
    },
    /** Re-queues a completion/started save that used every retry. False if there is none. */
    retry(lessonId: string, kind: Exclude<LessonSaveKind, "progress"> = "completed"): boolean {
      const key = keyOf({ lessonId, kind, viewerKey: deps.getViewerKey?.() });
      const item = failed.get(key);
      if (!item || reserved.has(key)) return false;
      failed.delete(key);
      // A manual retry is the viewer asking again: let the server decide whether this viewer is back.
      if (item.viewerKey) blockedViewers.delete(item.viewerKey);
      const { attempts: _attempts, deliveryId: _deliveryId, ...fresh } = item;
      void _attempts;
      void _deliveryId;
      return api.enqueue(fresh);
    },
    /**
     * Lets a viewer whose saves were held send again (the viewer tag they carry is still checked by
     * the server). Used when only progress ticks were held and there is no completion to retry.
     */
    releaseViewer(viewerKey: string | undefined): void {
      if (viewerKey) blockedViewers.delete(viewerKey);
    },
    /** Lessons whose completion could not be saved and can be retried by hand. */
    failures(): LessonSaveItem[] {
      return [...failed.values()].map(({ attempts: _a, deliveryId: _d, ...rest }) => {
        void _a;
        void _d;
        return rest;
      });
    },
    /** Test and diagnostics helper. */
    snapshot() {
      return {
        pending: pending.size,
        waiting: waiting.size,
        deferred: deferred.size,
        failed: failed.size,
        blockedViewers: blockedViewers.size,
        inFlight: inFlight !== null,
        reserved: reserved.size,
      };
    },
  };
  return api;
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
