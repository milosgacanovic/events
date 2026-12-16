import { dateOnlyCalendarDates } from "../time/dateOnly";

/**
 * "Add to calendar" payloads (iCalendar file and Google Calendar link).
 * A date-only event becomes an all-day entry covering the first to the last
 * day; both formats take an exclusive end date (the day after the last day).
 */
export type CalendarEventInput = {
  title: string;
  startUtc: string;
  endUtc: string;
  timezone: string;
  location: string;
  description: string;
  url: string;
  uid: string;
  dateOnly?: boolean;
};

function escapeIcsText(s: string): string {
  return s.replace(/\\/g, "\\\\").replace(/;/g, "\;").replace(/,/g, "\\,").replace(/\n/g, "\\n");
}

/** Local wall time "YYYYMMDDTHHMMSS" of an instant in `timezone`. */
export function formatDateForIcs(utcString: string, timezone: string): string {
  const date = new Date(utcString);
  const parts = new Intl.DateTimeFormat("en", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "00";
  const hour = get("hour") === "24" ? "00" : get("hour");
  return `${get("year")}${get("month")}${get("day")}T${hour}${get("minute")}${get("second")}`;
}

export function buildIcsContent(params: CalendarEventInput): string {
  const when = params.dateOnly
    ? (() => {
        const { start, endExclusive } = dateOnlyCalendarDates(params.startUtc, params.endUtc, params.timezone);
        return [`DTSTART;VALUE=DATE:${start}`, `DTEND;VALUE=DATE:${endExclusive}`];
      })()
    : [
        `DTSTART;TZID=${params.timezone}:${formatDateForIcs(params.startUtc, params.timezone)}`,
        `DTEND;TZID=${params.timezone}:${formatDateForIcs(params.endUtc, params.timezone)}`,
      ];
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//DanceResource//Events//EN",
    "BEGIN:VEVENT",
    `UID:${params.uid}@danceresource.org`,
    ...when,
    `SUMMARY:${escapeIcsText(params.title)}`,
    `LOCATION:${escapeIcsText(params.location)}`,
    `DESCRIPTION:${escapeIcsText(params.description)}`,
    `URL:${params.url}`,
    "END:VEVENT",
    "END:VCALENDAR",
  ];
  return lines.join("\r\n");
}

/** Google Calendar `dates=` value: UTC instants, or all-day dates for date-only events. */
export function googleCalendarDates(params: Pick<CalendarEventInput, "startUtc" | "endUtc" | "timezone" | "dateOnly">): string {
  if (params.dateOnly) {
    const { start, endExclusive } = dateOnlyCalendarDates(params.startUtc, params.endUtc, params.timezone);
    return `${start}/${endExclusive}`;
  }
  const utc = (s: string) => new Date(s).toISOString().replace(/[-:]/g, "").slice(0, 15) + "Z";
  return `${utc(params.startUtc)}/${utc(params.endUtc)}`;
}
