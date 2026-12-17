import { calendarDayInZone, formatCalendarDay, formatCalendarDayRange } from "./localeDates";

// Client-safe (no message catalogs imported): used by the server-built
// <title> and by the visible subtitle under the event H1, so they match.
// Same rule as every other date on the site (lib/localeDates.ts): the site
// language, Gregorian calendar, Latin digits.

const MULTI_DAY_MIN_MS = 20 * 60 * 60 * 1000;

/**
 * Locale-aware date in the event's own timezone. Multi-day events (different
 * local dates and ≥ 20h long, so a late class ending after midnight stays a
 * single day) render as a range, e.g. "12–14 Nov 2026".
 */
export function formatSeoDate(
  startIso: string,
  endIso: string | null | undefined,
  timeZone: string,
  locale: string,
  options: { weekday: boolean },
): string {
  const start = new Date(startIso);
  if (Number.isNaN(start.getTime())) return "";
  const end = endIso ? new Date(endIso) : null;
  const startDay = calendarDayInZone(start, timeZone);
  if (end !== null && !Number.isNaN(end.getTime()) && end.getTime() - start.getTime() >= MULTI_DAY_MIN_MS) {
    const endDay = calendarDayInZone(end, timeZone);
    const differs = endDay.year !== startDay.year || endDay.month !== startDay.month || endDay.day !== startDay.day;
    if (differs) return formatCalendarDayRange(startDay, endDay, locale);
  }
  return formatCalendarDay(startDay, locale, { weekday: options.weekday });
}
