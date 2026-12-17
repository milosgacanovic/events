import { toDisplayNamesLocale } from "./i18n/languageLabels";
import { FIXED_DATE_LOCALES } from "./fixedLocaleDates";

/**
 * One rule for every date on the site: dates follow the SITE language (the
 * locale from useI18n / the request), never the browser language.
 *
 * Gregorian calendar and Latin digits everywhere, so Thai does not show the
 * Buddhist year (2569) and Arabic does not switch to Arabic-Indic digits.
 * Times are not formatted here; they stay HH:mm.
 *
 * Client-safe: no message catalogs, no Node APIs.
 */

/** Site locale code ("en", "sr", …) → Intl locale for dates. */
export function dateLocale(siteLocale: string): string {
  // "17 Dec 2026" (day-month order) reads better internationally than en-US.
  if (!siteLocale || siteLocale === "en") return "en-GB";
  return toDisplayNamesLocale(siteLocale); // sr → sr-Latn (Intl defaults to Cyrillic)
}

const BASE_OPTIONS = { calendar: "gregory", numberingSystem: "latn" } as const;

const cache = new Map<string, Intl.DateTimeFormat>();

/** Cached Intl.DateTimeFormat in the site language, Gregorian + Latin digits. */
export function dateFormatter(siteLocale: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${siteLocale}|${JSON.stringify(options)}`;
  let fmt = cache.get(key);
  if (!fmt) {
    try {
      fmt = new Intl.DateTimeFormat(dateLocale(siteLocale), { ...options, ...BASE_OPTIONS });
    } catch {
      // Invalid timeZone (bad data) → same date, in UTC.
      fmt = new Intl.DateTimeFormat(dateLocale(siteLocale), { ...options, timeZone: "UTC", ...BASE_OPTIONS });
    }
    cache.set(key, fmt);
  }
  return fmt;
}

export type CalendarDay = { year: number; month: number; day: number };

export type DayStyle = {
  /** Include the year (default true). */
  year?: boolean;
  /** Include the short weekday ("Thu 17 Dec 2026"). */
  weekday?: boolean;
};

function dayOptions(style: DayStyle): Intl.DateTimeFormatOptions {
  return {
    timeZone: "UTC",
    ...(style.weekday ? { weekday: "short" as const } : {}),
    day: "numeric",
    month: "short",
    ...(style.year === false ? {} : { year: "numeric" as const }),
  };
}

// Noon UTC of the calendar day, formatted in UTC: the same day in every zone.
function dayToDate(d: CalendarDay): Date {
  return new Date(Date.UTC(d.year, d.month - 1, d.day, 12));
}

/**
 * Server (Node ICU) and browsers disagree on spacing in some languages: thin
 * or narrow no-break spaces around range dashes and before "г." / "р.", and
 * "~" with or without spaces in Korean. Normalised to plain forms, so the
 * text is identical wherever it is rendered: ordinary spaces; a range dash
 * between two numbers ("17–20", "17.–20.") has no spaces, any other range
 * dash has one on each side (so "2026 – 2 Jan" keeps its spaces).
 */
function normalizeSpacing(text: string): string {
  return text
    .replace(/[\u2009\u202f\u00a0]/g, " ")
    .replace(/\s*[–~～]\s*/g, (_m, offset: number, whole: string) => {
      const before = whole.slice(0, offset).trimEnd();
      const after = whole.slice(offset + _m.length).slice(0, 1);
      // "17–20", "17.–20." (a day number, optionally with its period)
      return /(^|\D)\d{1,2}\.?$/.test(before) && /\d/.test(after) ? "–" : " – ";
    })
    .replace(/ {2,}/g, " ")
    .trim();
}

function tidy(text: string, siteLocale: string, style: DayStyle): string {
  // en-GB puts a comma after the weekday ("Thu, 17 Dec 2026"); the site's
  // middle-dot separators already delimit, so drop it for English only.
  const t = normalizeSpacing(text);
  return style.weekday && siteLocale === "en" ? t.replace(/^(\p{L}+),\s/u, "$1 ") : t;
}

/** Languages the browser has no date data for: formatted from our own table. */
function formatFixed(day: CalendarDay, siteLocale: string, style: DayStyle): string | null {
  const table = FIXED_DATE_LOCALES[siteLocale];
  if (!table) return null;
  const key = `${style.weekday ? "w" : ""}${style.year === false ? "ny" : "y"}` as keyof typeof table;
  const st = table[key];
  const weekday = new Date(Date.UTC(day.year, day.month - 1, day.day, 12)).getUTCDay();
  return st.template
    .replace("{day}", String(day.day))
    .replace("{month}", st.months[day.month - 1])
    .replace("{year}", String(day.year))
    .replace("{weekday}", st.weekdays?.[weekday] ?? "");
}

/** "17 Dec 2026", "17. Dez. 2026", "2026年12月17日" for a calendar day. */
export function formatCalendarDay(day: CalendarDay, siteLocale: string, style: DayStyle = {}): string {
  const fixed = formatFixed(day, siteLocale, style);
  if (fixed !== null) return fixed;
  return tidy(dateFormatter(siteLocale, dayOptions(style)).format(dayToDate(day)), siteLocale, style);
}

function sameDay(a: CalendarDay, b: CalendarDay): boolean {
  return a.year === b.year && a.month === b.month && a.day === b.day;
}

type RangePart = Intl.DateTimeFormatPart & { source?: "startRange" | "endRange" | "shared" };

/**
 * True when the range pattern writes the first date as a full date in a
 * different style than the language's normal date (Japanese and Chinese
 * switch to "2026/12/17～2026/12/20").
 */
function rangeRestylesDates(fmt: Intl.DateTimeFormat, a: Date, b: Date): boolean {
  const startParts = (fmt.formatRangeToParts(a, b) as RangePart[]).filter((p) => p.source === "startRange");
  const types = new Set(startParts.map((p) => p.type));
  if (!(types.has("year") && types.has("month") && types.has("day"))) return false;
  const startText = startParts.map((p) => p.value).join("").trim();
  return !fmt.format(a).includes(startText);
}

/**
 * A span of calendar days: "17–20 Dec 2026", "17.–20. Dez. 2026",
 * "30 Dec 2026 – 2 Jan 2027". Where the language's range pattern switches to
 * another date style (Japanese, Chinese: "2026/12/17～2026/12/20"), it is
 * shown as two full dates instead.
 */
export function formatCalendarDayRange(
  first: CalendarDay,
  last: CalendarDay,
  siteLocale: string,
  style: DayStyle = {},
): string {
  if (sameDay(first, last)) return formatCalendarDay(first, siteLocale, style);
  if (FIXED_DATE_LOCALES[siteLocale]) {
    const firstText = formatCalendarDay(first, siteLocale, { ...style, year: first.year !== last.year });
    return `${firstText} – ${formatCalendarDay(last, siteLocale, style)}`;
  }
  const fmt = dateFormatter(siteLocale, dayOptions(style));
  const a = dayToDate(first);
  const b = dayToDate(last);
  const twoDates = () =>
    `${tidy(fmt.format(a), siteLocale, style)} – ${tidy(fmt.format(b), siteLocale, style)}`;
  if (typeof fmt.formatRange !== "function") return twoDates();
  try {
    if (rangeRestylesDates(fmt, a, b)) return twoDates();
    return tidy(fmt.formatRange(a, b), siteLocale, style);
  } catch {
    return twoDates();
  }
}

const dayKeyFormatters = new Map<string, Intl.DateTimeFormat>();

/** Calendar day of an instant in a timezone (UTC when the zone is invalid). */
export function calendarDayInZone(instant: Date, timeZone: string | null | undefined): CalendarDay {
  const zone = timeZone || "UTC";
  let fmt = dayKeyFormatters.get(zone);
  if (!fmt) {
    try {
      fmt = new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", calendar: "gregory", numberingSystem: "latn" });
    } catch {
      fmt = new Intl.DateTimeFormat("en-CA", { timeZone: "UTC", year: "numeric", month: "2-digit", day: "2-digit", calendar: "gregory", numberingSystem: "latn" });
    }
    dayKeyFormatters.set(zone, fmt);
  }
  const parts = fmt.formatToParts(instant);
  const n = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return { year: n("year"), month: n("month"), day: n("day") };
}

/** Calendar day of the browser's own zone (client-only screens). */
function calendarDayLocal(instant: Date): CalendarDay {
  return { year: instant.getFullYear(), month: instant.getMonth() + 1, day: instant.getDate() };
}

/**
 * A stored timestamp (created_at, synced at, …) as a date in the site
 * language. Without a timeZone it uses the viewer's own zone: only for
 * screens rendered in the browser (Manage, profile).
 */
export function formatSiteDate(
  value: string | number | Date | null | undefined,
  siteLocale: string,
  options: DayStyle & { timeZone?: string | null } = {},
): string {
  if (value === null || value === undefined || value === "") return "";
  const instant = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(instant.getTime())) return "";
  const day = options.timeZone ? calendarDayInZone(instant, options.timeZone) : calendarDayLocal(instant);
  return formatCalendarDay(day, siteLocale, options);
}

/** A local "YYYY-MM-DD" (date input value, date-only key) in the site language. */
export function formatIsoDay(isoDay: string, siteLocale: string, style: DayStyle = {}): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(isoDay);
  if (!m) return "";
  return formatCalendarDay({ year: Number(m[1]), month: Number(m[2]), day: Number(m[3]) }, siteLocale, style);
}
