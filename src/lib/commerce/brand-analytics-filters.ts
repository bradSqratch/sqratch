import { resolveCommerceClickAnalyticsDateRange } from "./commerce-click-analytics";

export function defaultBrandAnalyticsDates(now: Date) {
  const result = resolveCommerceClickAnalyticsDateRange({ now });
  if (!result.ok) throw new Error(result.error);
  return {
    dateFrom: result.range.start.toISOString().slice(0, 10),
    dateTo: result.range.end.toISOString().slice(0, 10),
  };
}

/** Empty controls are incomplete input, never implicit server defaults. */
export function brandAnalyticsDateError(dateFrom: string, dateTo: string): string | null {
  if (!dateFrom || !dateTo) return "Choose both From and To dates to load analytics.";
  const result = resolveCommerceClickAnalyticsDateRange({ dateFrom, dateTo });
  return result.ok ? null : result.error;
}

export type AnalyticsPreset = 7 | 30 | 90;
export const ANALYTICS_PRESETS: readonly AnalyticsPreset[] = [7, 30, 90];

const DAY_MS = 24 * 60 * 60 * 1000;

function utcDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** The UTC calendar-day range covering the last `days` days, ending today. */
export function presetRange(days: AnalyticsPreset, now: Date): { dateFrom: string; dateTo: string } {
  return { dateFrom: utcDay(new Date(now.getTime() - (days - 1) * DAY_MS)), dateTo: utcDay(now) };
}

/** Which preset the current dates match exactly, or null for a custom range. */
export function activePreset(dateFrom: string, dateTo: string, now: Date): AnalyticsPreset | null {
  for (const days of ANALYTICS_PRESETS) {
    const range = presetRange(days, now);
    if (range.dateFrom === dateFrom && range.dateTo === dateTo) return days;
  }
  return null;
}
