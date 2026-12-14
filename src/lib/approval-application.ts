/**
 * Reads the application payload stored in a creator or brand request's `reason`.
 *
 * Signup writes JSON into `reason` while the request is PENDING (see
 * src/app/api/auth/signup/route.ts). After a decision the same column holds the
 * decision text shown to the applicant, so JSON is only parsed for PENDING.
 * Display-only: this never throws and never returns HTML.
 */

export type ApplicationField = { key: string; label: string; value: string };

export type ParsedApplicationReason =
  | { kind: "empty" }
  | { kind: "text"; text: string }
  | { kind: "fields"; fields: ApplicationField[] };

/** Known signup keys, in display order. Unknown keys are ignored. */
const APPLICATION_FIELD_LABELS: ReadonlyArray<readonly [key: string, label: string]> = [
  ["displayName", "Display name"],
  ["websiteOrSocial", "Website or social"],
  ["shortReason", "Why they want access"],
  ["shopifyDomain", "Shopify store"],
  ["shortGoal", "Goal"],
];

function asTextOrEmpty(reason: unknown): string {
  return typeof reason === "string" ? reason.trim() : "";
}

export function parseApplicationReason(reason: unknown, status: unknown): ParsedApplicationReason {
  const text = asTextOrEmpty(reason);
  if (!text) return { kind: "empty" };
  if (status !== "PENDING") return { kind: "text", text };

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { kind: "text", text };
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { kind: "text", text };
  }

  const record = parsed as Record<string, unknown>;
  const knownKeys = APPLICATION_FIELD_LABELS.filter(([key]) => key in record);
  // JSON without any known signup key is not an application payload; show it as received.
  if (knownKeys.length === 0) return { kind: "text", text };

  const fields: ApplicationField[] = [];
  for (const [key, label] of knownKeys) {
    const value = asTextOrEmpty(record[key]);
    if (value) fields.push({ key, label, value });
  }
  return fields.length > 0 ? { kind: "fields", fields } : { kind: "empty" };
}
