export const WAITLIST_ENDPOINT = "/api/public/waitlist";

const FALLBACK_ERROR = "Something went wrong. Please try again.";

/**
 * POSTs a visitor's email to the public waitlist endpoint.
 * Resolves when the server accepts the request; throws an Error carrying the
 * server's `error` message (or a generic fallback) otherwise.
 */
export async function submitWaitlist(
  email: string,
  source: string,
  fetcher: typeof fetch = fetch
): Promise<void> {
  const res = await fetcher(WAITLIST_ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, source }),
  });

  if (res.ok) return;

  let message: string | undefined;
  try {
    const data = (await res.json()) as { error?: unknown };
    if (typeof data?.error === "string" && data.error) message = data.error;
  } catch {
    // Non-JSON error body: fall through to the generic message.
  }

  throw new Error(message || FALLBACK_ERROR);
}
