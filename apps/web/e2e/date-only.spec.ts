// Date-only events (`dateOnly`): dates without times everywhere, the same in
// "event timezone" and "your timezone" mode, whatever the viewer's zone.
// Browserless checks of the display helpers, run under several viewer zones
// (process TZ), like event-form-timezone.spec.ts.
import { buildIcsContent, dateOnlyJsonLdDates, googleCalendarDates } from "@dr-events/shared";
import { expect, test } from "@playwright/test";

import { eventFormStateFromApi, type AdminEventDetailResponse } from "../components/manage/EventFormTypes";
import { formatDateTimeRange, formatPointDateTime } from "../lib/datetime";
import { datetimeLocalToIso } from "../lib/formUtils";
import { formatSeoDate } from "../lib/seoDate";

// Honolulu 17–20 Dec 2026: first day 00:00, last day 23:59 local.
const MULTI = { start: "2026-12-17T10:00:00.000Z", end: "2026-12-21T09:59:00.000Z", tz: "Pacific/Honolulu" };
// Berlin 18 Dec 2026, one day: 00:00 local is still 17 Dec in UTC.
const ONE = { start: "2026-12-17T23:00:00.000Z", end: "2026-12-18T22:59:00.000Z", tz: "Europe/Berlin" };

const VIEWER_ZONES = ["UTC", "America/Los_Angeles", "Asia/Tokyo", "Pacific/Kiritimati"];

for (const viewerZone of VIEWER_ZONES) {
  test.describe(`viewer zone ${viewerZone}`, () => {
    test.beforeAll(() => {
      process.env.TZ = viewerZone;
    });

    test("one-day event: one date, no time, no zone label, in both modes", () => {
      for (const mode of ["event", "user"] as const) {
        const out = formatDateTimeRange(ONE.start, ONE.end, ONE.tz, mode, { dateOnly: true, locale: "en" });
        expect(out.primary).toBe("18 Dec 2026");
        expect(out.suffixLabel).toBeNull();
      }
    });

    test("multi-day event: first to last day, in both modes", () => {
      for (const mode of ["event", "user"] as const) {
        expect(formatDateTimeRange(MULTI.start, MULTI.end, MULTI.tz, mode, { dateOnly: true, locale: "en" }).primary)
          .toBe("17–20 Dec 2026");
      }
    });

    test("map card (point formatter) shows the same dates", () => {
      expect(formatPointDateTime(MULTI.start, MULTI.tz, "user", { dateOnly: true, endsAtIso: MULTI.end, locale: "en" }).primary)
        .toBe("17–20 Dec 2026");
      expect(formatPointDateTime(ONE.start, ONE.tz, "user", { dateOnly: true, locale: "en" }).primary).toBe("18 Dec 2026");
    });

    test("year boundary", () => {
      expect(formatDateTimeRange("2026-12-30T23:00:00.000Z", "2027-01-02T22:59:00.000Z", "Europe/Berlin", "user", { dateOnly: true, locale: "en" }).primary)
        .toBe("31 Dec 2026\u2009–\u20092 Jan 2027"); // ICU puts thin spaces around the dash
    });

    test("timed events are unchanged", () => {
      const out = formatDateTimeRange("2026-12-18T18:00:00.000Z", "2026-12-18T20:00:00.000Z", "Europe/Berlin", "event", { locale: "en" });
      expect(out.primary).toBe("18 Dec 2026 · 19:00–21:00");
      expect(out.suffixLabel).toBe("event");
    });

    test("host rows, city pages, series hubs (localized date): one date or a range", () => {
      expect(formatSeoDate(ONE.start, ONE.end, ONE.tz, "en", { weekday: false })).toBe("18 Dec 2026");
      expect(formatSeoDate(MULTI.start, MULTI.end, MULTI.tz, "en", { weekday: false })).toBe("17–20 Dec 2026");
    });

    test("JSON-LD: plain dates, last day inclusive", () => {
      expect(dateOnlyJsonLdDates(MULTI.start, MULTI.end, MULTI.tz)).toEqual({ startDate: "2026-12-17", endDate: "2026-12-20" });
      expect(dateOnlyJsonLdDates(ONE.start, ONE.end, ONE.tz)).toEqual({ startDate: "2026-12-18", endDate: "2026-12-18" });
    });

    test("calendar file: all-day entry first to last day", () => {
      const ics = buildIcsContent({
        title: "Retreat", startUtc: MULTI.start, endUtc: MULTI.end, timezone: MULTI.tz,
        location: "", description: "", url: "https://x", uid: "e1", dateOnly: true,
      });
      expect(ics).toContain("DTSTART;VALUE=DATE:20261217");
      expect(ics).toContain("DTEND;VALUE=DATE:20261221");
      expect(googleCalendarDates({ startUtc: ONE.start, endUtc: ONE.end, timezone: ONE.tz, dateOnly: true })).toBe("20261218/20261219");
    });

    test("edit form keeps the flag and edits dates, saved back as 00:00 / 23:59 local", () => {
      const state = eventFormStateFromApi({
        id: "e1", slug: "retreat", title: "Retreat", description_json: {},
        attendance_mode: "in_person", online_url: null, external_url: null,
        external_source: null, external_id: null, seriesId: "s1",
        practice_category_id: "cat", practice_subcategory_id: null, event_format_id: null,
        tags: [], languages: [], schedule_kind: "single", event_timezone: MULTI.tz,
        single_start_at: MULTI.start, single_end_at: MULTI.end,
        rrule: null, rrule_dtstart_local: null, duration_minutes: null, dateOnly: true,
        visibility: "public", status: "published", cover_image_path: null,
        is_imported: true, import_source: "x", detached_from_import: false, detached_at: null,
        organizer_roles: [], location_id: null, location: null,
      } as AdminEventDetailResponse);
      expect(state.dateOnly).toBe(true);
      // The date inputs show the calendar days.
      expect(state.singleStartAt.slice(0, 10)).toBe("2026-12-17");
      expect(state.singleEndAt.slice(0, 10)).toBe("2026-12-20");
      // Picking new days stores first day 00:00 and last day 23:59 in the event zone.
      expect(datetimeLocalToIso("2027-01-05T00:00", MULTI.tz)).toBe("2027-01-05T10:00:00.000Z");
      expect(datetimeLocalToIso("2027-01-07T23:59", MULTI.tz)).toBe("2027-01-08T09:59:00.000Z");
    });
  });
}
