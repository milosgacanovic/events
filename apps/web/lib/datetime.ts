import { dateOnlyDays } from "@dr-events/shared";
import { DateTime } from "luxon";

export type FormattedDateTime = {
  primary: string;
  /** Which zone the times are in; null for date-only events (no zone label). */
  suffixLabel: "event" | "user" | null;
};

export type DateDisplayOptions = {
  /** Date-only event: show the event's own calendar days, no times, no zone. */
  dateOnly?: boolean;
};

/**
 * Calendar days of a date-only event, the same in every time display mode:
 * "18 Dec 2026", "18 Dec – 20 Dec 2026", "30 Dec 2026 – 02 Jan 2027".
 */
export function formatDateOnlyRange(
  startsAtIso: string,
  endsAtIso: string | null | undefined,
  eventTimezone: string,
): string {
  const { firstDay, lastDay } = dateOnlyDays(startsAtIso, endsAtIso, eventTimezone);
  const first = DateTime.fromISO(firstDay, { zone: "utc" });
  if (firstDay === lastDay) return first.toFormat("dd LLL yyyy");
  const last = DateTime.fromISO(lastDay, { zone: "utc" });
  if (first.year === last.year) return `${first.toFormat("dd LLL")} – ${last.toFormat("dd LLL yyyy")}`;
  return `${first.toFormat("dd LLL yyyy")} – ${last.toFormat("dd LLL yyyy")}`;
}

export type TimeDisplayMode = "event" | "user";

function sameDay(start: DateTime, end: DateTime): boolean {
  return start.year === end.year && start.month === end.month && start.day === end.day;
}

function formatRange(start: DateTime, end: DateTime): string {
  if (sameDay(start, end)) {
    return `${start.toFormat("dd LLL yyyy")} · ${start.toFormat("HH:mm")}–${end.toFormat("HH:mm")}`;
  }

  return `${start.toFormat("dd LLL HH:mm")} – ${end.toFormat("dd LLL HH:mm yyyy")}`;
}

export function formatDateTimeRange(
  startsAtIso: string,
  endsAtIso: string,
  eventTimezone: string,
  mode: TimeDisplayMode = "user",
  options: DateDisplayOptions = {},
): FormattedDateTime {
  if (options.dateOnly) {
    return { primary: formatDateOnlyRange(startsAtIso, endsAtIso, eventTimezone), suffixLabel: null };
  }
  const startUtc = DateTime.fromISO(startsAtIso, { zone: "utc" });
  const endUtc = DateTime.fromISO(endsAtIso, { zone: "utc" });
  const useEventZone = mode === "event";
  const start = useEventZone ? startUtc.setZone(eventTimezone) : startUtc.toLocal();
  const end = useEventZone ? endUtc.setZone(eventTimezone) : endUtc.toLocal();
  const primary = formatRange(start, end);

  return {
    primary,
    suffixLabel: useEventZone ? "event" : "user",
  };
}

export function formatPointDateTime(
  startsAtIso: string,
  eventTimezone: string,
  mode: TimeDisplayMode = "user",
  options: DateDisplayOptions & { endsAtIso?: string | null } = {},
): FormattedDateTime {
  if (options.dateOnly) {
    return { primary: formatDateOnlyRange(startsAtIso, options.endsAtIso, eventTimezone), suffixLabel: null };
  }
  const startUtc = DateTime.fromISO(startsAtIso, { zone: "utc" });
  const useEventZone = mode === "event";
  const start = useEventZone ? startUtc.setZone(eventTimezone) : startUtc.toLocal();

  return {
    primary: `${start.toFormat("dd LLL yyyy")} · ${start.toFormat("HH:mm")}`,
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
