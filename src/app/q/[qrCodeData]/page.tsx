"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import CommonNavbar from "@/components/commonNavbar";

const UNCERTAIN_SCAN_COPY =
  "We couldn't confirm your scan. Your code may have been used already. Check your dashboard before scanning again.";

/**
 * The scan request may have reached the server before the connection failed
 * or the body could not be read. Scanning writes analytics and session
 * attribution and there is no status endpoint, so this state is shown as
 * "unconfirmed" and never retried automatically.
 */
class UncertainScanError extends Error {}

export default function QRLandingPage() {
  const params = useParams();
  const router = useRouter();
  const qrCodeData = params.qrCodeData as string;

  const [error, setError] = useState<string | null>(null);
  const [stopped, setStopped] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [checking, setChecking] = useState(false);
  const [checkedNotConfirmed, setCheckedNotConfirmed] = useState(false);

  // Read-only: asks whether THIS browser's own scan of THIS code took effect. It never repeats the
  // scan, so it cannot redeem, reward or record anything twice.
  const checkScanStatus = useCallback(async (): Promise<boolean> => {
    try {
      const response = await fetch(
        `/api/public/scan/status?qrCodeData=${encodeURIComponent(qrCodeData)}`,
        { credentials: "include", cache: "no-store" },
      );
      const body = (await response.json()) as { data?: { confirmed?: boolean; campaignSlug?: string } };
      if (response.ok && body.data?.confirmed === true && body.data.campaignSlug) {
        router.replace(`/c/${body.data.campaignSlug}`);
        return true;
      }
    } catch {
      // Still unknown: keep the uncertain screen.
    }
    return false;
  }, [qrCodeData, router]);

  const recheck = useCallback(async () => {
    setChecking(true);
    setCheckedNotConfirmed(false);
    const confirmed = await checkScanStatus();
    if (!confirmed) setCheckedNotConfirmed(true);
    setChecking(false);
  }, [checkScanStatus]);

  useEffect(() => {
    const run = async () => {
      try {
        // ensure anonymous session exists
        await fetch("/api/public/session", {
          method: "POST",
          credentials: "include",
        });

        let res: Response;
        try {
          res = await fetch("/api/public/scan", {
            method: "POST",
            credentials: "include",
            headers: {
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ qrCodeData }),
          });
        } catch {
          throw new UncertainScanError(UNCERTAIN_SCAN_COPY);
        }

        let data: { campaignSlug?: string; code?: string; error?: string } | null;
        try {
          data = await res.json();
        } catch {
          // A refused request (4xx, e.g. a proxy's HTML error page) was not processed: it is not
          // uncertain. Only a successful or server-failed response with an unreadable body is.
          if (!res.ok && res.status < 500) throw new Error("Invalid QR code.");
          throw new UncertainScanError(UNCERTAIN_SCAN_COPY);
        }

        if (!res.ok) {
          if (data?.code === "QR_REDEMPTION_STOPPED") setStopped(true);
          throw new Error(data?.error || "Invalid QR code.");
        }

        if (!data?.campaignSlug) {
          throw new Error("Campaign not found for this QR code.");
        }

        router.replace(`/c/${data.campaignSlug}`);
      } catch (error) {
        if (error instanceof UncertainScanError) {
          setUncertain(true);
          // One automatic read-only check: if the scan did take effect, continue as if it had answered.
          if (await checkScanStatus()) return;
        }
        setError(
          error instanceof Error
            ? error.message
            : "Failed to unlock this QR code.",
        );
      }
    };

    if (qrCodeData) {
      run();
    }
  }, [qrCodeData, router, checkScanStatus]);

  return (
    <div className="relative min-h-screen bg-page text-ink overflow-hidden">
      <div className="pointer-events-none absolute inset-0">
        <div className="absolute inset-0 bg-[radial-gradient(1100px_600px_at_50%_10%,rgba(var(--glow-primary-rgb),0.30),rgba(var(--scene-rgb),0)_70%)]" />
        <div className="absolute inset-0 bg-[radial-gradient(900px_520px_at_50%_55%,rgba(var(--glow-primary-rgb),0.13),rgba(var(--scene-rgb),0)_65%)]" />
        <div className="absolute inset-0 bg-[radial-gradient(900px_600px_at_10%_90%,rgba(var(--glow-secondary-rgb),0.10),rgba(var(--scene-rgb),0)_65%)]" />
        <div className="absolute inset-0 bg-[radial-gradient(1200px_900px_at_50%_50%,rgba(var(--scene-rgb),0)_35%,rgba(var(--scene-rgb),0.85)_100%)]" />
        <div className="absolute inset-x-0 bottom-0 h-64 bg-linear-to-b from-transparent to-section" />
      </div>

      <div className="relative z-10 flex min-h-screen flex-col">
        <CommonNavbar />

        <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col items-center justify-center px-6 pt-28 pb-12 sm:pt-32">
          <div className="w-full max-w-3xl text-center">
            <h1
              className="
                mt-2
                text-[40px] sm:text-[56px] lg:text-[64px]
                font-bold leading-[105%] tracking-[-0.03em]
                bg-[image:var(--heading-gradient)]
                bg-clip-text text-transparent
                drop-shadow-[0_0_12px_rgba(236,236,236,0.50)]
              "
            >
              {error
                ? uncertain
                  ? "Scan not confirmed"
                  : stopped
                    ? "Code unavailable"
                    : "Invalid QR"
                : "Unlocking..."}
            </h1>

            <p className="mt-3 text-[16px] sm:text-[18px] leading-[160%] text-copy-75">
              {error
                ? uncertain
                  ? "The result of this scan is unknown."
                  : stopped
                    ? "This code can't unlock anything right now."
                    : "This QR code could not be used."
                : "Please wait while we load your campaign."}
            </p>
          </div>

          <div
            className="
              relative mt-10 w-full max-w-md
              rounded-[28px]
              border border-edge/15
              bg-glass-6
              backdrop-blur-xl
              shadow-[0_8px_28px_rgba(72,57,34,0.06)] dark:shadow-[0_30px_90px_rgba(0,0,0,0.55)]
              overflow-hidden
              p-8 text-center
            "
          >
            <div className="pointer-events-none absolute inset-0 rounded-[28px] shadow-[inset_0_0_0_1px_rgba(255,255,255,0.08)]" />

            {error && uncertain ? (
              <div className="space-y-4">
                <p
                  role="status"
                  className="rounded-2xl border border-amber-400/40 bg-amber-400/15 px-4 py-3 text-left text-sm leading-6 text-amber-800 dark:border-amber-300/20 dark:bg-amber-400/10 dark:text-amber-100"
                >
                  {UNCERTAIN_SCAN_COPY}
                </p>
                {checkedNotConfirmed ? (
                  <p role="status" className="text-left text-sm text-copy-70">
                    We still can&apos;t find a scan for this code on this device. Check your dashboard before scanning again.
                  </p>
                ) : null}
                <div className="flex flex-wrap justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => void recheck()}
                    disabled={checking}
                    className="inline-flex rounded-full border border-edge/15 bg-inset/20 px-6 py-3 text-ink transition hover:bg-inset/40 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-60"
                  >
                    {checking ? "Checking..." : "Check again"}
                  </button>
                  <Link
                    href="/dashboard"
                    className="inline-flex rounded-full border border-edge bg-primary px-6 py-3 text-primary-foreground transition hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
                  >
                    Go to dashboard
                  </Link>
                  <Link
                    href="/login"
                    className="inline-flex rounded-full border border-edge/15 bg-inset/20 px-6 py-3 text-ink transition hover:bg-inset/40 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
                  >
                    Sign in
                  </Link>
                </div>
              </div>
            ) : error ? (
              <div className="space-y-4">
                <p className="text-red-700 dark:text-red-300">{error}</p>
                <Link
                  href="/"
                  className="inline-flex rounded-full border border-edge bg-primary px-6 py-3 text-primary-foreground transition hover:scale-[1.01] active:scale-[0.99] focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
                >
                  Go Home
                </Link>
              </div>
            ) : (
              <div className="flex flex-col items-center gap-4">
                <div className="h-12 w-12 animate-spin rounded-full border-4 border-edge border-t-transparent" />
                <p className="text-copy-80">Unlocking your experience...</p>
              </div>
            )}
          </div>
        </main>

        <div className="pb-6 text-center text-copy-55">
          © {new Date().getFullYear()} SQRATCH. All rights reserved.
        </div>
      </div>
    </div>
  );
}
