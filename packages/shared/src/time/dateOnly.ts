/**
 * Date-only events (`dateOnly`): start and end are calendar days in the
 * event's timezone. Start is the first day 00:00 local, end the last day
 * 23:59 local, last day inclusive. These helpers turn the stored instants
 * back into those calendar days, independent of the viewer's timezone.
 */

/** "YYYY-MM-DD" of an instant in `timeZone` (UTC if the zone is invalid). */
export function localDay(iso: string, timeZone: string): string {
  const date = new Date(iso);
  const fmt = (tz: string) =>
    new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
  try {
    return fmt(timeZone);
  } catch {
    return fmt("UTC");
  }
}

/** "YYYY-MM-DD" plus `days`. */
export function addDays(day: string, days: number): string {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y!, m! - 1, d! + days)).toISOString().slice(0, 10);
}

export type DateOnlyDays = {
  /** First calendar day, "YYYY-MM-DD". */
  firstDay: string;
  /** Last calendar day (inclusive), "YYYY-MM-DD". */
  lastDay: string;
};

/**
 * First and last calendar day of a date-only occurrence. An end at exactly
 * local midnight counts as the day before (exclusive end), so both 23:59 and
 * 00:00-next-day ends give the same last day.
 */
export function dateOnlyDays(startIso: string, endIso: string | null | undefined, timeZone: string): DateOnlyDays {
  const firstDay = localDay(startIso, timeZone);
  if (!endIso) return { firstDay, lastDay: firstDay };
  const endMs = Date.parse(endIso);
  const startMs = Date.parse(startIso);
  if (Number.isNaN(endMs) || endMs <= startMs) return { firstDay, lastDay: firstDay };
  const lastDay = localDay(new Date(endMs - 1).toISOString(), timeZone);
  return { firstDay, lastDay: lastDay < firstDay ? firstDay : lastDay };
}

/** Event JSON-LD dates for a date-only occurrence: plain dates, last day inclusive. */
export function dateOnlyJsonLdDates(startIso: string, endIso: string | null | undefined, timeZone: string): {
  startDate: string;
  endDate: string;
} {
  const { firstDay, lastDay } = dateOnlyDays(startIso, endIso, timeZone);
  return { startDate: firstDay, endDate: lastDay };
}

/**
 * iCalendar / Google Calendar all-day range. Both use an exclusive end date,
 * so the end is the day after the last day.
 */
export function dateOnlyCalendarDates(startIso: string, endIso: string | null | undefined, timeZone: string): {
  /** "YYYYMMDD" */
  start: string;
  /** "YYYYMMDD", the day after the last day */
  endExclusive: string;
} {
  const { firstDay, lastDay } = dateOnlyDays(startIso, endIso, timeZone);
  const compact = (day: string) => day.replace(/-/g, "");
  return { start: compact(firstDay), endExclusive: compact(addDays(lastDay, 1)) };
}
