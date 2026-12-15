"use client";

import Image from "next/image";
import Link from "next/link";
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import {
  fetchJson,
  getErrorMessage,
  RequestError,
} from "@/components/experience/client-utils";
import { ExperienceShell, GatePanel, LoadingView, ErrorView, PageCard } from "@/components/experience/experience-shell";
import { LessonCheckpoint } from "@/components/experience/lesson-checkpoint";
import type { ExperienceShellData } from "@/components/experience/types";
import { Button } from "@/components/ui/button";
import { createResumeGuard } from "@/lib/lesson-resume-guard";
import {
  createLessonProgressSaver,
  isRetryableSaveError,
  isViewerChangedError,
  LessonSaveViewerChangedError,
  type LessonSaveItem,
} from "@/lib/lesson-progress-queue";
import {
  createPlaybackTracker,
  formatPlaybackTime,
  mergePlaybackProgress,
  resolveResumeStart,
} from "@/lib/lesson-playback-tracker";
import {
  lessonRewardLine,
  type ClaimStatus,
  type ParticipationPolicy,
} from "@/lib/checkpoint-copy";
import {
  isSafeClickPathSegment,
  parsePublicLessonProducts,
  type PublicLessonProductCard,
} from "@/lib/commerce/public-commerce-response";

type LessonYouTubePlayer = {
  getCurrentTime: () => number;
  getDuration: () => number;
  seekTo: (seconds: number, allowSeekAhead: boolean) => void;
  cueVideoById?: (options: { videoId: string; startSeconds: number }) => void;
  playVideo?: () => void;
  pauseVideo?: () => void;
  getPlayerState?: () => number;
  destroy?: () => void;
};

type LessonYouTubePlayerState = {
  PLAYING: number;
  PAUSED: number;
  ENDED: number;
};

type LessonYouTubePlayerFactory = new (
  elementId: string,
  options: {
    videoId: string;
    playerVars?: Record<string, string | number>;
    events?: {
      onReady?: (event: { target: LessonYouTubePlayer }) => void;
      onStateChange?: (event: {
        target: LessonYouTubePlayer;
        data: number;
      }) => void;
    };
  },
) => LessonYouTubePlayer;

type LessonYouTubeNamespace = {
  Player: LessonYouTubePlayerFactory;
  PlayerState?: LessonYouTubePlayerState;
};

type LessonWindow = Window &
  typeof globalThis & {
    YT?: LessonYouTubeNamespace;
    onYouTubeIframeAPIReady?: () => void;
  };

type LessonResponse = {
  /** Identifies the viewer this page was opened for; saves carry it so they are never credited to another. */
  viewerTag: string | null;
  experience: ExperienceShellData;
  course: {
    id: string;
    title: string;
    access: "PUBLIC" | "PRIVATE";
  };
  lesson: {
    id: string;
    title: string;
    description: string | null;
    videoSource: "YOUTUBE" | "UPLOAD";
    youtubeUrl: string | null;
    videoAssetUrl: string | null;
    participationPolicy?: ParticipationPolicy;
    completionPointsReward?: number;
    claimStatus?: ClaimStatus | null;
  };
  participationPolicy?: ParticipationPolicy;
  completionPointsReward?: number;
  claimStatus?: ClaimStatus | null;
  previousLesson: {
    id: string;
    title: string;
  } | null;
  nextLesson: {
    id: string;
    title: string;
  } | null;
  canAccess: boolean;
};

type LessonProgressResponse = {
  viewerTag: string | null;
  lessonProgress: Array<{
    lessonId: string;
    isCompleted: boolean;
    lastPositionSeconds: number;
    updatedAt: string;
  }>;
  courseProgress: Array<{
    courseId: string;
    totalLessons: number;
    completedLessons: number;
    progressPercent: number;
  }>;
};

/**
 * Owned by `parsePublicLessonProducts`, which is what actually proves a
 * payload matches at runtime. Aliased rather than re-declared so the rendered
 * shape and the validated shape cannot drift.
 */
type LessonProductsResponse = { items: PublicLessonProductCard[] };

async function loadYouTubeApi() {
  const lessonWindow = window as LessonWindow;

  if (lessonWindow.YT?.Player) {
    return lessonWindow.YT;
  }

  await new Promise<void>((resolve) => {
    const existingScript = document.getElementById("youtube-iframe-api");

    if (!existingScript) {
      const script = document.createElement("script");
      script.id = "youtube-iframe-api";
      script.src = "https://www.youtube.com/iframe_api";
      document.body.appendChild(script);
    }

    const previousReady = lessonWindow.onYouTubeIframeAPIReady;
    lessonWindow.onYouTubeIframeAPIReady = () => {
      previousReady?.();
      resolve();
    };

    if (lessonWindow.YT?.Player) {
      resolve();
    }
  });

  return (window as LessonWindow).YT;
}

type SavedLessonProgress = {
  progress: {
    lessonId: string;
    lastPositionSeconds: number;
    isCompleted: boolean;
    updatedAt: string;
  };
};

type LessonSaveEvent =
  | { type: "saved"; item: LessonSaveItem; result: SavedLessonProgress }
  | { type: "gave-up"; item: LessonSaveItem; retryable: boolean; viewerChanged: boolean; message: string };

// The viewer tag the page was opened for, so a queued save is never delivered under a different
// viewer. The server checks it against the real session too; this is only the first line.
let currentViewerKey: string | undefined;

/** The server refused a save because the cookies now belong to a different viewer than the page's. */
const isViewerRejection = (error: unknown) =>
  error instanceof RequestError &&
  error.status === 409 &&
  typeof error.code === "string" &&
  error.code.startsWith("VIEWER_");

/** Abort a save the server has not answered within this long; it is then retried. */
const SAVE_TIMEOUT_MS = 15000;

const lessonSaveListeners = new Set<(event: LessonSaveEvent) => void>();

// One queue for the whole page session, so a pending save outlives the lesson component that
// requested it (the lesson route is a dynamic segment and remounts on every lesson change).
const lessonSaver = createLessonProgressSaver<SavedLessonProgress>({
  send: async (item, signal) => {
    try {
      return await fetchJson<SavedLessonProgress>("/api/progress/lesson", {
      method: "POST",
      signal,
      headers: { "Content-Type": "application/json" },
      // The completion must survive the page being closed or navigated away right after the end.
      keepalive: item.kind === "completed",
      body: JSON.stringify({
        viewerTag: item.viewerKey,
        lessonId: item.lessonId,
        lastPositionSeconds: Math.floor(item.seconds),
        isCompleted: item.isCompleted,
        eventName: item.eventName,
        progressPercent:
          item.duration && item.duration > 0
            ? Math.min(100, Math.round((item.seconds / item.duration) * 100))
            : null,
      }),
      });
    } catch (error) {
      // Never an ordinary failure: the server will not accept this save for the current viewer.
      if (isViewerRejection(error)) {
        throw new LessonSaveViewerChangedError(
          "You are signed in as a different account than this page was opened for.",
        );
      }
      throw error;
    }
  },
  isRetryable: isRetryableSaveError,
  timeoutMs: SAVE_TIMEOUT_MS,
  getViewerKey: () => currentViewerKey,
  schedule: (run, delayMs) => {
    window.setTimeout(run, delayMs);
  },
  onSaved: (item, result) => {
    lessonSaveListeners.forEach((listener) => listener({ type: "saved", item, result }));
  },
  onGiveUp: (item, error) => {
    console.error("Failed to save lesson progress:", error);
    const viewerChanged = isViewerChangedError(error);
    lessonSaveListeners.forEach((listener) =>
      listener({
        type: "gave-up",
        item,
        viewerChanged,
        retryable: viewerChanged || isRetryableSaveError(error),
        message: getErrorMessage(error, "Progress could not be saved."),
      }),
    );
  },
});

function extractYouTubeId(url: string) {
  try {
    const parsed = new URL(url);

    if (parsed.hostname.includes("youtu.be")) {
      return parsed.pathname.replace("/", "");
    }

    if (parsed.searchParams.get("v")) {
      return parsed.searchParams.get("v");
    }

    const parts = parsed.pathname.split("/");
    return parts[parts.length - 1] || null;
  } catch {
    return null;
  }
}

export function ExperienceLessonClient({
  experienceSlug,
  lessonId,
}: {
  experienceSlug: string;
  lessonId: string;
}) {
  const [data, setData] = useState<LessonResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<LessonProgressResponse | null>(null);
  const [products, setProducts] = useState<LessonProductsResponse["items"]>([]);
  const [productsLoading, setProductsLoading] = useState(false);
  const [productsError, setProductsError] = useState<string | null>(null);
  const [clickingProductId, setClickingProductId] = useState<string | null>(null);
  const ytPlayerRef = useRef<LessonYouTubePlayer | null>(null);
  const ytPollRef = useRef<number | null>(null);
  const resumePositionRef = useRef(0);
  const resumeCompletedRef = useRef(false);
  const ytVideoIdRef = useRef<string | null>(null);
  const resumeGuardRef = useRef<ReturnType<typeof createResumeGuard> | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const playerId = useId();
  const lessonIdRef = useRef(lessonId);
  // The playback rules (started once, completion once, keep saving after 95%) live in one place so
  // the YouTube and uploaded players cannot drift apart.
  const [tracker] = useState(() =>
    createPlaybackTracker({
      now: () => Date.now(),
      enqueue: (save) => {
        lessonSaver.enqueue({
          lessonId: lessonIdRef.current,
          viewerKey: currentViewerKey,
          ...save,
        });
      },
    }),
  );
  const [resumeOffer, setResumeOffer] = useState<{ seconds: number } | null>(null);
  const [saveFailure, setSaveFailure] = useState<{
    retryable: boolean;
    viewerChanged?: boolean;
    message: string;
  } | null>(null);

  const currentLessonProgress = progress?.lessonProgress[0] || null;

  useEffect(() => {
    resumePositionRef.current = currentLessonProgress?.lastPositionSeconds || 0;
    resumeCompletedRef.current = currentLessonProgress?.isCompleted === true;
  }, [currentLessonProgress?.lastPositionSeconds, currentLessonProgress?.isCompleted]);

  useEffect(() => {
    // Already credited: replays and later ticks need no completion request.
    if (currentLessonProgress?.isCompleted && currentLessonProgress.lessonId === lessonId) {
      tracker.confirmed();
    }
  }, [currentLessonProgress?.isCompleted, currentLessonProgress?.lessonId, lessonId, tracker]);

  useEffect(() => {
    tracker.reset();
    lessonIdRef.current = lessonId;
    resumePositionRef.current = 0;
    resumeCompletedRef.current = false;
    setResumeOffer(null);
    // A completion that could not be saved earlier is still retryable when the viewer comes back.
    const unsaved = lessonSaver
      .failures()
      .find((item) => item.lessonId === lessonId && item.kind === "completed" && item.viewerKey === currentViewerKey);
    setSaveFailure(
      unsaved ? { retryable: true, message: "Progress could not be saved." } : null,
    );

    if (ytPollRef.current) {
      window.clearInterval(ytPollRef.current);
      ytPollRef.current = null;
    }
  }, [lessonId, tracker]);

  useEffect(() => {
    if (!data) return;
    currentViewerKey = data.viewerTag ?? undefined;
  }, [data]);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      setError(null);

      try {
        // Opening a lesson can establish a guest cookie. Read progress only after that response
        // so both responses describe the same viewer, including on the first visit.
        const lessonResult = await fetchJson<LessonResponse>(
          `/api/public/experience/${experienceSlug}/lessons/${lessonId}`,
        );
        const progressResult = await fetchJson<LessonProgressResponse>(
          `/api/progress/lesson?lessonId=${lessonId}`,
        );

        if (!lessonResult.viewerTag || lessonResult.viewerTag !== progressResult.viewerTag) {
          throw new Error("Your account changed while this page was loading. Reload to continue.");
        }

        if (cancelled) return;
        setData(lessonResult);
        setProgress(progressResult);
      } catch (error) {
        if (!cancelled) setError(getErrorMessage(error, "Failed to load lesson."));
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    void load();
    return () => { cancelled = true; };
  }, [experienceSlug, lessonId]);

  useEffect(() => {
    if (!data?.canAccess) {
      setProducts([]);
      setProductsError(null);
      setProductsLoading(false);
      return;
    }

    async function loadProducts() {
      setProductsLoading(true);
      setProductsError(null);

      try {
        // Validated at RUNTIME, not merely cast. `fetchJson` ends in `as T`,
        // so a body missing `items` previously left `products` undefined and
        // the render threw on `products.length === 0`.
        const parsed = parsePublicLessonProducts(
          await fetchJson<unknown>(
            `/api/public/experience/${experienceSlug}/lessons/${lessonId}/products`,
          ),
        );

        if (!parsed) {
          // An inaccessible lesson legitimately returns `items: []`, which
          // parses fine and renders the empty state. Reaching here means the
          // payload itself was malformed, which is an error, not "no products".
          setProducts([]);
          setProductsError("Failed to load lesson products.");
          return;
        }

        setProducts(parsed.items);
      } catch (error) {
        setProductsError(
          getErrorMessage(error, "Failed to load lesson products."),
        );
      } finally {
        setProductsLoading(false);
      }
    }

    void loadProducts();
  }, [data?.canAccess, experienceSlug, lessonId]);

  // Applies save results for the lesson currently on screen. A result for a lesson the viewer has
  // already left is ignored here, so a late response can never overwrite the new lesson's state.
  useEffect(() => {
    const listener = (event: LessonSaveEvent) => {
      if (event.item.lessonId !== lessonIdRef.current) {
        return;
      }

      // A result (success or held) for a viewer other than the one on this page must never touch
      // this page's state: after navigation the page belongs to the new viewer.
      if (event.item.viewerKey && event.item.viewerKey !== currentViewerKey) {
        return;
      }

      if (event.type === "gave-up") {
        if (event.item.kind === "completed" || event.viewerChanged) {
          // Allow the next near-end tick or end event to ask again, and tell the viewer.
          if (event.item.kind === "completed") tracker.completionFailed();
          setSaveFailure({
            retryable: event.retryable,
            viewerChanged: event.viewerChanged,
            message: event.message,
          });
        }
        return;
      }

      if (event.item.kind === "completed") {
        tracker.confirmed();
        setSaveFailure(null);
      }

      setProgress((previous) => ({
        viewerTag: event.item.viewerKey ?? null,
        lessonProgress: [mergePlaybackProgress(previous?.lessonProgress[0], event.result.progress)],
        courseProgress: previous?.courseProgress || [],
      }));
    };

    // A completion still queued behind another save, or waiting to retry, lives only in memory:
    // send it as the page is hidden or closed. If the page was only backgrounded, a transient
    // failure there defers the completion instead of giving up, and it is re-queued on return.
    const onVisibility = () => {
      if (document.visibilityState === "hidden") {
        lessonSaver.flush();
      } else {
        lessonSaver.resume();
      }
    };
    const onPageHide = () => lessonSaver.flush();
    const onPageShow = () => lessonSaver.resume();

    lessonSaveListeners.add(listener);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("pageshow", onPageShow);
    return () => {
      lessonSaveListeners.delete(listener);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("pageshow", onPageShow);
    };
  }, [tracker]);

  // Saves go through one shared queue (see lesson-progress-queue.ts): nothing is dropped while
  // another save is in flight, progress ticks coalesce, a completion is retried a bounded number
  // of times, and the queue outlives this component. The completion is marked "sent" only when
  // the server confirms it (see the listener above).
  const retrySave = useCallback(() => {
    if (lessonSaver.retry(lessonId)) {
      tracker.retrying();
      setSaveFailure(null);
    } else if (saveFailure?.viewerChanged && lessonSaver.retry(lessonId, "started")) {
      setSaveFailure(null);
    } else if (saveFailure?.viewerChanged) {
      // Only progress ticks were held: let this viewer send again; the server still verifies who it is.
      lessonSaver.releaseViewer(currentViewerKey);
      setSaveFailure(null);
    }
  }, [lessonId, saveFailure?.viewerChanged, tracker]);

  // The player is already cued at the resume point, so these never seek-and-autoplay behind the
  // viewer's back: Resume is an explicit Play, Start over only moves the playhead.
  const startOrResume = useCallback(() => {
    resumeGuardRef.current?.markInteracted();
    setResumeOffer(null);
    if (videoRef.current) {
      void videoRef.current.play();
    } else {
      ytPlayerRef.current?.playVideo?.();
    }
  }, []);

  const startOver = useCallback(() => {
    resumeGuardRef.current?.markInteracted();
    setResumeOffer(null);
    if (videoRef.current) {
      videoRef.current.currentTime = 0;
    } else if (ytVideoIdRef.current) {
      ytPlayerRef.current?.cueVideoById?.({
        videoId: ytVideoIdRef.current,
        startSeconds: 0,
      });
    }
  }, []);

  function handleOpenProduct(product: LessonProductsResponse["items"][number]) {
    // Every item here is a `CampaignLessonProduct` (see the GET route this list
    // is fetched from), so `product.id` is always an opaque
    // `CampaignLessonProduct.id` and always routes through the server-side
    // click-attribution hop. The raw `product.productUrl` is deliberately never
    // opened directly: that would bypass the public-storefront gate, the
    // campaign-scope check, and attribution.
    //
    // `id` is interpolated into a URL PATH, so it is re-checked against the
    // path-safe alphabet at the point of use. `parsePublicLessonProducts`
    // already rejects an item carrying an unsafe id; this fails closed if a
    // future caller ever renders an unvalidated item.
    if (!isSafeClickPathSegment(product.id)) {
      return;
    }

    setClickingProductId(product.id);
    // The server-side click hop is the sole commerce click evidence.
    window.open(
      `/api/public/experience/${encodeURIComponent(experienceSlug)}/lessons/${encodeURIComponent(lessonId)}/products/click/${product.id}`,
      "_blank",
      "noopener,noreferrer",
    );
    setClickingProductId((current) => (current === product.id ? null : current));
  }

  useEffect(() => {
    if (!data?.canAccess) {
      return;
    }

    if (data.lesson.videoSource !== "YOUTUBE" || !data.lesson.youtubeUrl) {
      return;
    }

    const videoId = extractYouTubeId(data.lesson.youtubeUrl);

    if (!videoId) {
      return;
    }

    let cancelled = false;

    void loadYouTubeApi().then((YT) => {
      if (cancelled) {
        return;
      }

      if (!YT?.Player) {
        return;
      }

      ytVideoIdRef.current = videoId;
      // Cue at zero until the duration is known. An explicit Play while metadata is
      // still loading starts there and the resume guard must leave that playback alone.
      let hasPlayed = false;
      ytPlayerRef.current = new YT.Player(playerId, {
        videoId,
        playerVars: {
          rel: 0,
          modestbranding: 1,
          playsinline: 1,
        },
        events: {
          onReady: (event: { target: LessonYouTubePlayer }) => {
            // The duration may not be known yet (getDuration() is 0 until metadata arrives): the
            // guard decides now if it can, and otherwise keeps asking, a bounded number of times.
            if (cancelled || hasPlayed) return;
            const target = event.target;
            resumeGuardRef.current?.cancel();
            const guard = createResumeGuard({
              getSaved: () => ({
                lastPositionSeconds: resumePositionRef.current,
                isCompleted: resumeCompletedRef.current,
              }),
              getDuration: () => target.getDuration(),
              getCurrentTime: () => target.getCurrentTime(),
              cuedAtSeconds: 0,
              cueAt: (seconds) => target.cueVideoById?.({ videoId, startSeconds: seconds }),
              setOffer: setResumeOffer,
              schedule: (run, delayMs) => {
                const handle = window.setTimeout(run, delayMs);
                return () => window.clearTimeout(handle);
              },
            });
            resumeGuardRef.current = guard;
            guard.start();
          },
          onStateChange: (event: {
            target: LessonYouTubePlayer;
            data: number;
          }) => {
            if (cancelled) return;
            const player = event.target;
            const playerState = (window as LessonWindow).YT?.PlayerState;

            // Cued / buffering / unstarted often arrive together with the duration.
            if (event.data !== playerState?.PLAYING) resumeGuardRef.current?.nudge();

            if (event.data === playerState?.PLAYING) {
              hasPlayed = true;
              resumeGuardRef.current?.markInteracted();
              setResumeOffer(null);
              tracker.playing(player.getCurrentTime(), player.getDuration());

              if (ytPollRef.current) {
                window.clearInterval(ytPollRef.current);
              }

              ytPollRef.current = window.setInterval(() => {
                const currentTime = player.getCurrentTime();
                const duration = player.getDuration();
                tracker.tick(currentTime, duration);
              }, 5000);
            }

            if (event.data === playerState?.PAUSED) {
              if (ytPollRef.current) {
                window.clearInterval(ytPollRef.current);
                ytPollRef.current = null;
              }
              const currentTime = player.getCurrentTime();
              const duration = player.getDuration();
              tracker.tick(currentTime, duration, true);
            }

            if (event.data === playerState?.ENDED) {
              if (ytPollRef.current) {
                window.clearInterval(ytPollRef.current);
                ytPollRef.current = null;
              }
              tracker.ended(player.getDuration());
            }
          },
        },
      });
    });

    return () => {
      cancelled = true;
      resumeGuardRef.current?.cancel();
      resumeGuardRef.current = null;
      if (ytPollRef.current) {
        window.clearInterval(ytPollRef.current);
        ytPollRef.current = null;
      }
      ytPlayerRef.current?.destroy?.();
      ytPlayerRef.current = null;
    };
  }, [
    data?.canAccess,
    data?.lesson.videoSource,
    data?.lesson.youtubeUrl,
    lessonId,
    playerId,
    tracker,
  ]);

  if (loading) {
    return <LoadingView label="Loading lesson..." />;
  }

  if (error || !data) {
    return <ErrorView
        message={error || "Lesson not found."}
        onRetry={() => window.location.reload()}
        href={`/x/${experienceSlug}`}
        backLabel="Back to experience"
      />;
  }

  const policy: ParticipationPolicy =
    data.participationPolicy ?? data.lesson.participationPolicy ?? "LEGACY_SELF_REPORTED";
  const rewardPoints = data.completionPointsReward ?? data.lesson.completionPointsReward ?? 0;
  const isOwner = data.experience.isCreatorOwner === true;
  const rewardLine = lessonRewardLine({ policy, points: rewardPoints, isOwner });

  return (
    <ExperienceShell
      experience={data.experience}
      activeTab="learn"
      actions={
        <div className="space-y-3">
          <Button
            asChild
            variant="outline"
            className="w-full rounded-full border-edge/20 bg-transparent text-ink hover:bg-glass-10"
          >
            <Link href={`/x/${data.experience.slug}/courses/${data.course.id}`}>
              Back to Course
            </Link>
          </Button>
          {data.nextLesson && (
            <Button
              asChild
              className="w-full rounded-full border border-edge bg-primary text-primary-foreground"
            >
              <Link href={`/x/${data.experience.slug}/lessons/${data.nextLesson.id}`}>
                Next Lesson
              </Link>
            </Button>
          )}
        </div>
      }
    >
      {!data.canAccess ? (
        <GatePanel
          experience={data.experience}
          returnTo={`/x/${experienceSlug}/lessons/${lessonId}`}
          surface="lesson"
        />
      ) : (
        <div className="grid gap-6 xl:grid-cols-[1.25fr_0.75fr]">
          <PageCard className="overflow-hidden">
            <div className="space-y-6">
              <div>
                <p className="text-xs uppercase tracking-[0.24em] text-copy-45">
                  {data.course.title}
                </p>
                <h2 className="mt-2 text-3xl font-semibold">{data.lesson.title}</h2>
                {data.lesson.description && (
                  <p className="mt-3 max-w-3xl text-sm leading-7 text-copy-70">
                    {data.lesson.description}
                  </p>
                )}
              </div>

              {data.lesson.videoSource === "UPLOAD" && data.lesson.videoAssetUrl ? (
                <video
                  ref={videoRef}
                  controls
                  className="aspect-video w-full rounded-3xl border border-edge/10 bg-black"
                  src={data.lesson.videoAssetUrl}
                  onLoadedMetadata={(event) => {
                    if (!event.currentTarget.paused) return;
                    // Position the playhead only; never start playback.
                    const plan = resolveResumeStart({
                      lastPositionSeconds: resumePositionRef.current,
                      isCompleted: resumeCompletedRef.current,
                      durationSeconds: event.currentTarget.duration,
                    });
                    if (plan.startSeconds > 0) {
                      event.currentTarget.currentTime = plan.startSeconds;
                    }
                    setResumeOffer(plan.offer ? { seconds: plan.startSeconds } : null);
                  }}
                  onPlay={(event) => {
                    setResumeOffer(null);
                    tracker.playing(
                      event.currentTarget.currentTime,
                      event.currentTarget.duration,
                    );
                  }}
                  onPause={(event) =>
                    tracker.tick(
                      event.currentTarget.currentTime,
                      event.currentTarget.duration,
                      true,
                    )
                  }
                  onTimeUpdate={(event) =>
                    tracker.tick(
                      event.currentTarget.currentTime,
                      event.currentTarget.duration,
                    )
                  }
                  onEnded={(event) => tracker.ended(event.currentTarget.duration)}
                />
              ) : (
                <div
                  id={playerId}
                  className="aspect-video w-full overflow-hidden rounded-3xl border border-edge/10 bg-black"
                />
              )}

              {resumeOffer ? (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-copy-70">
                  <span className="tabular-nums">
                    Resumes at {formatPlaybackTime(resumeOffer.seconds)}
                  </span>
                  <Button
                    type="button"
                    size="sm"
                    className="rounded-full"
                    onClick={startOrResume}
                  >
                    Resume
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="rounded-full border-edge/20 bg-transparent"
                    onClick={startOver}
                  >
                    Start over
                  </Button>
                </div>
              ) : null}

              {saveFailure ? (
                <div
                  role="alert"
                  className="flex flex-wrap items-center gap-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm text-amber-800 dark:text-amber-200"
                >
                  <span>
                    {saveFailure.viewerChanged
                      ? "Your account changed in another tab, so this lesson's progress wasn't saved. Switch back to the original account and Retry, or reload to continue with the current account."
                      : `Progress not saved.${saveFailure.retryable ? "" : ` ${saveFailure.message}`}`}
                  </span>
                  {saveFailure.retryable ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="rounded-full border-amber-500/40 bg-transparent"
                      onClick={retrySave}
                    >
                      Retry
                    </Button>
                  ) : null}
                  {saveFailure.viewerChanged ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="rounded-full border-amber-500/40 bg-transparent"
                      onClick={() => window.location.reload()}
                    >
                      Reload
                    </Button>
                  ) : null}
                </div>
              ) : null}

              {rewardLine ? (
                <p className="text-sm font-medium text-copy-70">{rewardLine}</p>
              ) : null}
            </div>
          </PageCard>

          <div className="space-y-6">
            {policy === "CHECKPOINT" ? (
              <LessonCheckpoint
                key={data.viewerTag}
                viewerTag={data.viewerTag ?? null}
                experienceSlug={experienceSlug}
                lessonId={lessonId}
                points={rewardPoints}
                isLoggedIn={data.experience.isLoggedIn === true}
                isOwner={isOwner}
                claimStatus={data.claimStatus ?? data.lesson.claimStatus ?? null}
                returnTo={`/x/${experienceSlug}/lessons/${lessonId}`}
              />
            ) : null}

            <PageCard>
              <h3 className="text-xl font-semibold">Progress</h3>
              <p className="mt-3 text-sm text-copy-65">
                {currentLessonProgress?.isCompleted
                  ? "Completed"
                  : currentLessonProgress?.lastPositionSeconds
                    ? `Resume from ${currentLessonProgress.lastPositionSeconds}s`
                    : "Not started yet"}
              </p>
              <div className="mt-6 flex flex-wrap gap-3">
                {data.previousLesson && (
                  <Button
                    asChild
                    variant="outline"
                    className="rounded-full border-edge/20 bg-transparent text-ink hover:bg-glass-10"
                  >
                    <Link
                      href={`/x/${data.experience.slug}/lessons/${data.previousLesson.id}`}
                    >
                      Previous
                    </Link>
                  </Button>
                )}
                {data.nextLesson && (
                  <Button
                    asChild
                    className="rounded-full border border-edge bg-primary text-primary-foreground"
                  >
                    <Link
                      href={`/x/${data.experience.slug}/lessons/${data.nextLesson.id}`}
                    >
                      Next
                    </Link>
                  </Button>
                )}
              </div>
            </PageCard>

            <PageCard>
              <h3 className="text-xl font-semibold">Related Products</h3>
              <div className="mt-5 space-y-4">
                {productsLoading ? (
                  <p className="text-sm text-copy-65">
                    Loading lesson products...
                  </p>
                ) : productsError ? (
                  <p className="text-sm text-red-700 dark:text-red-300">{productsError}</p>
                ) : products.length === 0 ? (
                  <p className="text-sm text-copy-65">
                    No products are linked to this lesson yet.
                  </p>
                ) : (
                  products.map((product) => (
                    <div
                      key={product.id}
                      className="rounded-3xl border border-edge/10 bg-inset/20 p-4"
                    >
                      <div className="flex items-center gap-4">
                        {product.imageUrl ? (
                          <Image
                            src={product.imageUrl}
                            alt={product.title || "Lesson product"}
                            width={64}
                            height={64}
                            /* `object-contain` inside this fixed 64px canvas:
                               provider product images vary in aspect ratio and
                               `object-cover` cropped tall bottle shots. The
                               thumbnail footprint is unchanged. */
                            className="h-16 w-16 rounded-2xl bg-glass-5 object-contain p-1"
                          />
                        ) : (
                          <div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-glass-8 text-xs text-copy-45">
                            Link
                          </div>
                        )}
                        <div>
                          <p className="font-medium">
                            {product.title || "Shop product"}
                          </p>
                          {product.priceText && (
                            <p className="mt-1 text-sm text-copy-55">
                              {product.priceText}
                            </p>
                          )}
                        </div>
                      </div>

                      <Button
                        type="button"
                        onClick={() => handleOpenProduct(product)}
                        disabled={clickingProductId === product.id}
                        className="mt-4 w-full rounded-full border border-edge bg-primary text-primary-foreground"
                      >
                        {clickingProductId === product.id
                          ? "Opening..."
                          : "View product"}
                      </Button>
                    </div>
                  ))
                )}
              </div>
            </PageCard>
          </div>
        </div>
      )}
    </ExperienceShell>
  );
}
