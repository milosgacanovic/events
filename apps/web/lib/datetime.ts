import { dateOnlyDays } from "@dr-events/shared";
import { DateTime } from "luxon";
import { formatCalendarDay, formatCalendarDayRange, type CalendarDay } from "./localeDates";

export type FormattedDateTime = {
  primary: string;
  /** Which zone the times are in; null for date-only events (no zone label). */
  suffixLabel: "event" | "user" | null;
};

export type DateDisplayOptions = {
  /** Site language (useI18n().locale). Dates follow it; times stay HH:mm. */
  locale: string;
  /** Date-only event: show the event's own calendar days, no times, no zone. */
  dateOnly?: boolean;
};

function isoDayToCalendarDay(isoDay: string): CalendarDay {
  const [year, month, day] = isoDay.split("-").map(Number);
  return { year, month, day };
}

/**
 * Calendar days of a date-only event, the same in every time display mode,
 * in the site language: "18 Dec 2026", "18–20 Dec 2026", "30 Dec 2026 – 2 Jan 2027".
 */
export function formatDateOnlyRange(
  startsAtIso: string,
  endsAtIso: string | null | undefined,
  eventTimezone: string,
  locale: string,
): string {
  const { firstDay, lastDay } = dateOnlyDays(startsAtIso, endsAtIso, eventTimezone);
  return formatCalendarDayRange(isoDayToCalendarDay(firstDay), isoDayToCalendarDay(lastDay), locale);
}

export type TimeDisplayMode = "event" | "user";

function sameDay(start: DateTime, end: DateTime): boolean {
  return start.year === end.year && start.month === end.month && start.day === end.day;
}

function dayOf(dt: DateTime): CalendarDay {
  return { year: dt.year, month: dt.month, day: dt.day };
}

function formatRange(start: DateTime, end: DateTime, locale: string): string {
  if (sameDay(start, end)) {
    return `${formatCalendarDay(dayOf(start), locale)} · ${start.toFormat("HH:mm")}–${end.toFormat("HH:mm")}`;
  }
  // "15 Dec 01:00 – 20 Dec 2026 01:00"; the start keeps its year only when
  // the range crosses a year boundary.
  const startDay = formatCalendarDay(dayOf(start), locale, { year: start.year !== end.year });
  return `${startDay} ${start.toFormat("HH:mm")} – ${formatCalendarDay(dayOf(end), locale)} ${end.toFormat("HH:mm")}`;
}

export function formatDateTimeRange(
  startsAtIso: string,
  endsAtIso: string,
  eventTimezone: string,
  mode: TimeDisplayMode = "user",
  options: DateDisplayOptions,
): FormattedDateTime {
  if (options.dateOnly) {
    return { primary: formatDateOnlyRange(startsAtIso, endsAtIso, eventTimezone, options.locale), suffixLabel: null };
  }
  const startUtc = DateTime.fromISO(startsAtIso, { zone: "utc" });
  const endUtc = DateTime.fromISO(endsAtIso, { zone: "utc" });
  const useEventZone = mode === "event";
  const start = useEventZone ? startUtc.setZone(eventTimezone) : startUtc.toLocal();
  const end = useEventZone ? endUtc.setZone(eventTimezone) : endUtc.toLocal();
  const primary = formatRange(start, end, options.locale);

  return {
    primary,
    suffixLabel: useEventZone ? "event" : "user",
  };
}

export function formatPointDateTime(
  startsAtIso: string,
  eventTimezone: string,
  mode: TimeDisplayMode = "user",
  options: DateDisplayOptions & { endsAtIso?: string | null },
): FormattedDateTime {
  if (options.dateOnly) {
    return { primary: formatDateOnlyRange(startsAtIso, options.endsAtIso, eventTimezone, options.locale), suffixLabel: null };
  }
  const startUtc = DateTime.fromISO(startsAtIso, { zone: "utc" });
  const useEventZone = mode === "event";
  const start = useEventZone ? startUtc.setZone(eventTimezone) : startUtc.toLocal();

  return {
    primary: `${formatCalendarDay(dayOf(start), options.locale)} · ${start.toFormat("HH:mm")}`,
    suffixLabel: useEventZone ? "event" : "user",
  };
}

/**
 * ISO 8601 in the event's local time with its UTC offset, e.g.
 * "2026-11-11T18:30:00-06:00" (Google's preferred Event JSON-LD form).
 * Falls back to the UTC ISO string when the zone is unknown/invalid.
 */
export function toZonedIsoString(isoUtc: string, timeZone: string | null | undefined): string {
  const utc = DateTime.fromISO(isoUtc, { zone: "utc" });
  if (!utc.isValid) return isoUtc;
  if (!timeZone) return utc.toISO({ suppressMilliseconds: true }) ?? isoUtc;
  const local = utc.setZone(timeZone);
  if (!local.isValid) return utc.toISO({ suppressMilliseconds: true }) ?? isoUtc;
  return local.toISO({ suppressMilliseconds: true, includeOffset: true }) ?? isoUtc;
}
