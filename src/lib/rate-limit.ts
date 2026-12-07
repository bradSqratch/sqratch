/**
 * In-memory sliding-window rate limiter.
 *
 * LIMITATION: This uses a module-level Map. On serverless platforms (Vercel),
 * each function instance has its own Map that resets on cold start. This means
 * the effective limit is per-instance, not per-deployment. For low-volume
 * abuse protection (spam, enumeration) this is sufficient. For stricter limits
 * use a shared store (Upstash, Redis).
 */

import { NextResponse } from "next/server";

export interface RateLimitEntry {
  count: number;
  resetAt: number;
}

export const store = new Map<string, RateLimitEntry>();
const MAX_IN_MEMORY_KEYS = 10_000;

export interface RateLimitResult {
  success: boolean;
  remaining: number;
  resetAt: number;
}

export interface RateLimitBackend {
  check(key: string, limit: number, windowMs: number): RateLimitResult;
}

function pruneExpiredEntries(now: number) {
  for (const [key, entry] of store) {
    if (entry.resetAt <= now) store.delete(key);
  }

  while (store.size >= MAX_IN_MEMORY_KEYS) {
    const oldestKey = store.keys().next().value as string | undefined;
    if (!oldestKey) break;
    store.delete(oldestKey);
  }
}

/**
 * Check and increment the rate limit for a key.
 *
 * @param key      Unique key (combine IP + endpoint + optional identifier)
 * @param limit    Maximum allowed requests per window
 * @param windowMs Window duration in milliseconds
 */
export function rateLimit(
  key: string,
  limit: number,
  windowMs: number,
): RateLimitResult {
  const now = Date.now();
  if (store.size >= MAX_IN_MEMORY_KEYS) pruneExpiredEntries(now);
  const entry = store.get(key);

  if (!entry || entry.resetAt <= now) {
    // New window.
    store.set(key, { count: 1, resetAt: now + windowMs });
    return { success: true, remaining: limit - 1, resetAt: now + windowMs };
  }

  if (entry.count >= limit) {
    return { success: false, remaining: 0, resetAt: entry.resetAt };
  }

  entry.count += 1;
  return { success: true, remaining: limit - entry.count, resetAt: entry.resetAt };
}

type HeaderSource =
  | Record<string, unknown>
  | { get(name: string): string | null | undefined };

/**
 * The client address for rate limiting and throttling. This is the single resolver
 * used by every IP-keyed limit (login throttle included). On Vercel it prefers the
 * headers the platform sets itself (`x-vercel-forwarded-for`, `x-real-ip`); otherwise
 * the LAST `x-forwarded-for` entry (added by the nearest proxy), since a client can
 * prepend entries to that header. Returns "unknown" when no address is available.
 */
export function clientIp(headers?: HeaderSource) {
  const text = (name: string) => {
    const value =
      headers && typeof (headers as { get?: unknown }).get === "function"
        ? (headers as { get(name: string): string | null | undefined }).get(name)
        : (headers as Record<string, unknown> | undefined)?.[name];
    return typeof value === "string" ? value.split(",").map((part) => part.trim()).filter(Boolean) : [];
  };
  // Platform-set headers are trustworthy only where the platform overwrites them (Vercel).
  // Anywhere else a client could rotate them, so only the last forwarded hop is used.
  if (process.env.VERCEL) {
    const platform = text("x-vercel-forwarded-for")[0] || text("x-real-ip")[0];
    if (platform) return platform;
  }
  return text("x-forwarded-for").at(-1) || "unknown";
}

/**
 * Client IP for a Next.js request. Delegates to `clientIp`.
 */
export function getRequestIp(req: { headers: { get(name: string): string | null } }): string {
  return clientIp(req.headers);
}

/**
 * Build a 429 NextResponse with Retry-After header.
 */
export function rateLimitResponse(resetAt: number): NextResponse {
  const retryAfterSec = Math.ceil((resetAt - Date.now()) / 1000);
  return NextResponse.json(
    { error: "Too many requests. Please try again later." },
    {
      status: 429,
      headers: { "Retry-After": String(retryAfterSec) },
    },
  );
}
