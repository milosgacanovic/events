// Dates follow the SITE language (never the browser language), with the
// Gregorian calendar and Latin digits; times stay HH:mm. Browserless checks of
// the shared helpers (lib/localeDates.ts) behind cards, the event page, the
// map card, host rows, city pages, series hubs, profile and Manage.
//
//   npx playwright test apps/web/e2e/locale-dates.spec.ts
import { readdirSync } from "node:fs";
import path from "node:path";

import { expect, test } from "@playwright/test";

import { formatDateTimeRange, formatPointDateTime } from "../lib/datetime";
import { formatCalendarDayRange, formatIsoDay, formatSiteDate } from "../lib/localeDates";
import { formatSeoDate } from "../lib/seoDate";
import { formatDateTime as formatCityDateTime, formatDay as formatSeriesDay } from "../lib/seoLanding";

const SITE_LOCALES = readdirSync(path.join(__dirname, "../i18n/messages"))
  .filter((f) => f.endsWith(".json"))
  .map((f) => f.replace(/\.json$/, ""));

// Berlin, 17 Dec 2026 18:00–21:00 local.
const TIMED = { start: "2026-12-17T17:00:00.000Z", end: "2026-12-17T20:00:00.000Z", tz: "Europe/Berlin" };
// Berlin, 15 Dec 01:00 – 20 Dec 01:00 local.
const MULTI = { start: "2026-12-15T00:00:00.000Z", end: "2026-12-20T00:00:00.000Z", tz: "Europe/Berlin" };
// Date-only, Berlin 17–20 Dec 2026 (first day 00:00, last day 23:59).
const DATE_ONLY = { start: "2026-12-16T23:00:00.000Z", end: "2026-12-20T22:59:00.000Z", tz: "Europe/Berlin" };

function render(locale: string) {
  return {
    timed: formatDateTimeRange(TIMED.start, TIMED.end, TIMED.tz, "event", { locale }).primary,
    multi: formatDateTimeRange(MULTI.start, MULTI.end, MULTI.tz, "event", { locale }).primary,
    dateOnly: formatDateTimeRange(DATE_ONLY.start, DATE_ONLY.end, DATE_ONLY.tz, "event", { locale, dateOnly: true }).primary,
    map: formatPointDateTime(TIMED.start, TIMED.tz, "event", { locale }).primary,
  };
}

const EXPECTED: Record<string, ReturnType<typeof render>> = {
  en: {
    timed: "17 Dec 2026 · 18:00–21:00",
    multi: "15 Dec 01:00 – 20 Dec 2026 01:00",
    dateOnly: "17–20 Dec 2026",
    map: "17 Dec 2026 · 18:00",
  },
  de: {
    timed: "17. Dez. 2026 · 18:00–21:00",
    multi: "15. Dez. 01:00 – 20. Dez. 2026 01:00",
    dateOnly: "17.–20. Dez. 2026",
    map: "17. Dez. 2026 · 18:00",
  },
  sr: {
    timed: "17. dec 2026. · 18:00–21:00",
    multi: "15. dec 01:00 – 20. dec 2026. 01:00",
    dateOnly: "17.–20. dec 2026.",
    map: "17. dec 2026. · 18:00",
  },
  ja: {
    timed: "2026年12月17日 · 18:00–21:00",
    multi: "12月15日 01:00 – 2026年12月20日 01:00",
    dateOnly: "2026年12月17日 – 2026年12月20日",
    map: "2026年12月17日 · 18:00",
  },
};

// Strip bidi/format marks and normalise spaces before comparing.
const clean = (s: string) => s.replace(/[‎‏؜]/g, "").replace(/[   ]/g, " ");

test.describe("site-language dates", () => {
  test.beforeAll(() => {
    // A viewer zone far from the events: event-mode output must not depend on it.
    process.env.TZ = "Pacific/Kiritimati";
  });

  for (const [locale, expected] of Object.entries(EXPECTED)) {
    test(`${locale}: timed, multi-day, date-only, map`, () => {
      const out = render(locale);
      expect({
        timed: clean(out.timed),
        multi: clean(out.multi),
        dateOnly: clean(out.dateOnly),
        map: clean(out.map),
      }).toEqual(expected);
    });
  }

  test("every site language: Gregorian year, Latin digits, times unchanged, localized month", () => {
    expect(SITE_LOCALES.length).toBeGreaterThanOrEqual(35);
    for (const locale of SITE_LOCALES) {
      const out = render(locale);
      for (const [kind, text] of Object.entries(out)) {
        const where = `${locale} ${kind}: ${text}`;
        expect(text, where).toMatch(/2026/); // Gregorian (Thai would say 2569)
        expect(text, where).not.toMatch(/2569/);
        expect(text, where).not.toMatch(/[٠-٩۰-۹०-९๐-๙]/); // no non-Latin digits
      }
      expect(out.timed, locale).toContain("18:00–21:00");
      expect(out.map, locale).toContain("18:00");
      expect(out.multi, locale).toContain("01:00");
      expect(out.dateOnly, locale).not.toMatch(/\d{1,2}:\d{2}/);
      // Never the old fixed English format, except where the language's own
      // short month really is "Dec" (English and a few Latin-script languages).
      if (!["en", "nl", "id", "no", "da", "sv", "ro", "zu"].includes(locale)) {
        expect(out.timed, locale).not.toMatch(/\bDec\b/);
      }
    }
  });

  test("Serbian is Latin script, never Cyrillic", () => {
    for (const text of Object.values(render("sr"))) expect(text).not.toMatch(/[Ѐ-ӿ]/);
    expect(formatSeoDate(TIMED.start, TIMED.end, TIMED.tz, "sr", { weekday: true })).not.toMatch(/[Ѐ-ӿ]/);
  });

  test("Thai: Gregorian year on every surface", () => {
    expect(formatSeoDate(TIMED.start, TIMED.end, TIMED.tz, "th", { weekday: false })).toContain("2026");
    expect(formatCityDateTime(TIMED.start, TIMED.tz, "th")).toContain("2026");
    expect(formatSeriesDay(TIMED.start, TIMED.tz, "th")).toContain("2026");
    expect(formatSiteDate(TIMED.start, "th", { timeZone: TIMED.tz })).toContain("2026");
  });

  test("Arabic: Latin digits on every surface", () => {
    for (const text of [
      ...Object.values(render("ar")),
      formatSeoDate(MULTI.start, MULTI.end, MULTI.tz, "ar", { weekday: false }),
      formatCityDateTime(TIMED.start, TIMED.tz, "ar"),
      formatSeriesDay(TIMED.start, TIMED.tz, "ar"),
    ]) {
      expect(text).not.toMatch(/[٠-٩۰-۹]/);
      expect(text).toMatch(/2026/);
    }
  });

  test("Japanese and Chinese date ranges are two full dates, not all-numeric", () => {
    for (const locale of ["ja", "zh"]) {
      const out = formatCalendarDayRange({ year: 2026, month: 12, day: 17 }, { year: 2026, month: 12, day: 20 }, locale);
      expect(out, locale).not.toMatch(/\d+\/\d+\/\d+/);
      expect(out, locale).toContain(" – ");
      expect(out, locale).toMatch(/12月20日/);
    }
    // Other languages keep the compact range.
    expect(formatCalendarDayRange({ year: 2026, month: 12, day: 17 }, { year: 2026, month: 12, day: 20 }, "ko"))
      .toMatch(/20일/);
  });

  test("ranges across a year boundary carry both years", () => {
    const de = formatCalendarDayRange({ year: 2026, month: 12, day: 30 }, { year: 2027, month: 1, day: 2 }, "de");
    expect(clean(de)).toBe("30. Dez. 2026 – 2. Jan. 2027");
    const timed = formatDateTimeRange("2026-12-31T20:00:00.000Z", "2027-01-01T03:00:00.000Z", "Europe/Berlin", "event", { locale: "en" });
    expect(timed.primary).toBe("31 Dec 2026 21:00 – 1 Jan 2027 04:00");
  });

  test("host rows, city pages, series hubs use the same rule", () => {
    expect(formatSeoDate(TIMED.start, TIMED.end, TIMED.tz, "de", { weekday: false })).toBe("17. Dez. 2026");
    expect(formatSeoDate(DATE_ONLY.start, DATE_ONLY.end, DATE_ONLY.tz, "de", { weekday: false })).toBe("17.–20. Dez. 2026");
    expect(formatSeoDate(TIMED.start, TIMED.end, TIMED.tz, "en", { weekday: true })).toBe("Thu 17 Dec 2026");
    expect(formatSeriesDay(TIMED.start, TIMED.tz, "en")).toBe("Thu 17 Dec 2026");
    expect(formatSeoDate(DATE_ONLY.start, DATE_ONLY.end, DATE_ONLY.tz, "ja", { weekday: false })).toBe("2026年12月17日 – 2026年12月20日");
  });

  test("profile and Manage dates: site language, not the browser's", () => {
    expect(formatSiteDate("2026-12-17T12:00:00Z", "de", { timeZone: "UTC" })).toBe("17. Dez. 2026");
    expect(formatSiteDate("2026-12-17T12:00:00Z", "sr", { timeZone: "UTC", weekday: true, year: false })).not.toMatch(/[Ѐ-ӿ]/);
    expect(formatSiteDate("2026-12-17T12:00:00Z", "en", { timeZone: "UTC", weekday: true, year: false })).toBe("Thu 17 Dec");
    expect(formatSiteDate("not a date", "en")).toBe("");
    expect(formatIsoDay("2026-12-17", "de", { year: false })).toBe("17. Dez.");
  });
});

// Server (Node ICU 78) vs browser (Chromium ICU 77) comparison, 2026-12-17:
// differences a visitor could see are fixed here, so both render the same.
test.describe("same text on server and in the browser", () => {
  test("Icelandic, Georgian, Zulu: own table (Chromium has no date data for them)", () => {
    const day = { year: 2026, month: 12, day: 17 };
    expect(formatCalendarDayRange(day, day, "is")).toBe("17. des. 2026");
    expect(formatSiteDate("2026-12-17T12:00:00Z", "is", { timeZone: "UTC", weekday: true })).toBe("fim., 17. des. 2026");
    expect(formatSiteDate("2026-12-17T12:00:00Z", "ka", { timeZone: "UTC" })).toBe("17 დეკ. 2026");
    expect(formatSiteDate("2026-12-17T12:00:00Z", "zu", { timeZone: "UTC", year: false })).toBe("Dis 17");
    expect(formatCalendarDayRange(day, { year: 2026, month: 12, day: 20 }, "is")).toBe("17. des. – 20. des. 2026");
    expect(formatCalendarDayRange({ year: 2026, month: 12, day: 30 }, { year: 2027, month: 1, day: 2 }, "zu"))
      .toBe("Dis 30, 2026 – Jan 2, 2027");
  });

  test("plain spaces: no thin / narrow no-break spaces, no spacing variants around range dashes", () => {
    const r = (a: [number, number, number], b: [number, number, number], l: string) =>
      formatCalendarDayRange({ year: a[0], month: a[1], day: a[2] }, { year: b[0], month: b[1], day: b[2] }, l);
    expect(r([2026, 12, 17], [2026, 12, 20], "en")).toBe("17–20 Dec 2026");
    expect(r([2026, 11, 29], [2026, 12, 2], "en")).toBe("29 Nov – 2 Dec 2026");
    expect(r([2026, 12, 30], [2027, 1, 2], "en")).toBe("30 Dec 2026 – 2 Jan 2027");
    expect(r([2026, 12, 17], [2026, 12, 20], "de")).toBe("17.–20. Dez. 2026");
    expect(r([2026, 11, 29], [2026, 12, 2], "de")).toBe("29. Nov. – 2. Dez. 2026");
    expect(r([2026, 12, 17], [2026, 12, 20], "ru")).toBe("17–20 дек. 2026 г.");
    expect(r([2026, 12, 17], [2026, 12, 20], "ko")).toBe("2026년 12월 17일 – 20일");
    for (const l of SITE_LOCALES) {
      for (const text of Object.values(render(l))) expect(text, l).not.toMatch(/[\u2009\u202f\u00a0]/);
    }
  });
});
