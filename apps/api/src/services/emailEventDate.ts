import { dateOnlyDays } from "@dr-events/shared";
import { DateTime } from "luxon";

/**
 * Event date line in notification e-mails (host alerts, saved-search
 * digests). English, as the rest of the e-mail; localizing e-mails is a
 * separate topic.
 *
 * - timed events: unchanged, "Thu, Dec 17, 2026, 6:00 PM CET" (event zone);
 * - date-only events: the event's own calendar days, no time, no zone:
 *   "Thu, Dec 17, 2026", "Dec 17 – Dec 20, 2026",
 *   "Dec 30, 2026 – Jan 2, 2027".
 */
export type EmailEventDateInput = {
  startsAtUtc: string | Date;
  endsAtUtc: string | Date | null;
  eventTimezone: string | null;
  dateOnly: boolean;
};

const toIso = (value: string | Date): string => (value instanceof Date ? value.toISOString() : value);

export function formatEmailEventDate(input: EmailEventDateInput): string {
  const zone = input.eventTimezone ?? "utc";
  const dt =
    input.startsAtUtc instanceof Date
      ? DateTime.fromJSDate(input.startsAtUtc, { zone: "utc" }).setZone(zone)
      : DateTime.fromISO(input.startsAtUtc, { zone: "utc" }).setZone(zone);
  if (!dt.isValid) {
    return input.startsAtUtc instanceof Date ? input.startsAtUtc.toISOString() : input.startsAtUtc;
  }

  if (input.dateOnly) {
    const { firstDay, lastDay } = dateOnlyDays(
      toIso(input.startsAtUtc),
      input.endsAtUtc ? toIso(input.endsAtUtc) : null,
      input.eventTimezone ?? "UTC",
    );
    const first = DateTime.fromISO(firstDay, { zone: "utc" });
    if (firstDay === lastDay) {
      return first.toLocaleString({ weekday: "short", month: "short", day: "numeric", year: "numeric" });
    }
    const last = DateTime.fromISO(lastDay, { zone: "utc" });
    const withYear = { month: "short", day: "numeric", year: "numeric" } as const;
    const startText = first.year === last.year
      ? first.toLocaleString({ month: "short", day: "numeric" })
      : first.toLocaleString(withYear);
    return `${startText} – ${last.toLocaleString(withYear)}`;
  }

  return dt.toLocaleString({
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  });
}
