// Event form Start/End are wall-clock times in the EVENT's timezone, whatever
// the browser's zone is. Browserless checks of the conversion helpers, run
// under several "browser" zones (process TZ) that differ from the event zone.
import { expect, test } from "@playwright/test";

import {
  applyDuplicateDate,
  duplicateFormState,
  eventFormStateFromApi,
  type DuplicateTemplateResponse,
} from "../components/manage/EventFormTypes";
import { datetimeLocalToIso, isoToDatetimeLocal } from "../lib/formUtils";
import { isZonedLocalInPast, utcToZonedLocal, zonedLocalToUtc } from "../lib/zonedTime";

function apiEvent(overrides: Partial<DuplicateTemplateResponse> = {}): DuplicateTemplateResponse {
  return {
    id: "e1",
    slug: "test-event",
    title: "Test Event",
    description_json: {},
    attendance_mode: "in_person",
    online_url: null,
    external_url: null,
    external_source: null,
    external_id: null,
    seriesId: "s1",
    practice_category_id: "cat",
    practice_subcategory_id: null,
    event_format_id: null,
    tags: [],
    languages: [],
    schedule_kind: "single",
    event_timezone: "UTC",
    single_start_at: "2027-04-15T18:00:00.000Z",
    single_end_at: "2027-04-15T21:00:00.000Z",
    rrule: null,
    rrule_dtstart_local: null,
    duration_minutes: null,
    visibility: "public",
    status: "draft",
    cover_image_path: null,
    is_imported: false,
    import_source: null,
    detached_from_import: false,
    detached_at: null,
    organizer_roles: [],
    location_id: null,
    location: null,
    duplicate: { sourceEventId: "e1", sourceSlug: "test-event", sourceTitle: "Test Event", canJoinSeries: true },
    ...overrides,
  };
}

const iso = (localValue: string, zone: string) => datetimeLocalToIso(localValue, zone);

for (const browserZone of ["Europe/Belgrade", "America/Los_Angeles", "Asia/Tokyo"]) {
  test.describe(`browser zone ${browserZone}`, () => {
    test.beforeEach(() => {
      process.env.TZ = browserZone;
    });

    test("the browser zone is really in effect", () => {
      const winterOffset = new Date(Date.UTC(2027, 0, 15, 12)).getTimezoneOffset();
      expect(winterOffset).toBe({ "Europe/Belgrade": -60, "America/Los_Angeles": 480, "Asia/Tokyo": -540 }[browserZone]);
    });

    test("UTC event 18:00-21:00 shows 18:00-21:00 and saves unchanged (the reported bug)", () => {
      const state = eventFormStateFromApi(apiEvent());
      expect(state.singleStartAt).toBe("2027-04-15T18:00");
      expect(state.singleEndAt).toBe("2027-04-15T21:00");
      expect(iso(state.singleStartAt, state.eventTimezone)).toBe("2027-04-15T18:00:00.000Z");
      expect(iso(state.singleEndAt, state.eventTimezone)).toBe("2027-04-15T21:00:00.000Z");
    });

    test("duplicate prefill uses event-zone times", () => {
      const { info } = duplicateFormState(apiEvent());
      expect(info).toMatchObject({ startTime: "18:00", endTime: "21:00", dayOffset: 0 });
      const { start, end } = applyDuplicateDate("2027-05-20", info);
      expect(iso(start, "UTC")).toBe("2027-05-20T18:00:00.000Z");
      expect(iso(end, "UTC")).toBe("2027-05-20T21:00:00.000Z");
    });

    test("event crossing midnight in its own zone keeps its local dates", () => {
      // Los Angeles 22:00 -> 01:00 next day (PDT, UTC-7)
      const ev = apiEvent({
        event_timezone: "America/Los_Angeles",
        single_start_at: "2027-05-21T05:00:00.000Z",
        single_end_at: "2027-05-21T08:00:00.000Z",
      });
      const state = eventFormStateFromApi(ev);
      expect(state.singleStartAt).toBe("2027-05-20T22:00");
      expect(state.singleEndAt).toBe("2027-05-21T01:00");
      const { info } = duplicateFormState(ev);
      expect(info.dayOffset).toBe(1);
      const { start, end } = applyDuplicateDate("2027-06-30", info);
      expect(start).toBe("2027-06-30T22:00");
      expect(end).toBe("2027-07-01T01:00");
      expect(iso(start, "America/Los_Angeles")).toBe("2027-07-01T05:00:00.000Z");
      expect(iso(end, "America/Los_Angeles")).toBe("2027-07-01T08:00:00.000Z");
    });

    test("UTC midnight boundary for a zone ahead of UTC", () => {
      // Tokyo 07:00 on 1 Jan is 22:00 UTC on 31 Dec
      expect(isoToDatetimeLocal("2026-12-31T22:00:00.000Z", "Asia/Tokyo")).toBe("2027-01-01T07:00");
      expect(iso("2027-01-01T07:00", "Asia/Tokyo")).toBe("2026-12-31T22:00:00.000Z");
    });

    test("duplicating across a DST change keeps the local clock time", () => {
      // London 18:00 GMT (UTC+0) in March, duplicated to a date after the
      // 28 Mar 2027 change: 18:00 BST is 17:00 UTC.
      const ev = apiEvent({
        event_timezone: "Europe/London",
        single_start_at: "2027-03-20T18:00:00.000Z",
        single_end_at: "2027-03-20T20:00:00.000Z",
      });
      const { info } = duplicateFormState(ev);
      expect(info).toMatchObject({ startTime: "18:00", endTime: "20:00" });
      const { start, end } = applyDuplicateDate("2027-04-03", info);
      expect(iso(start, "Europe/London")).toBe("2027-04-03T17:00:00.000Z");
      expect(iso(end, "Europe/London")).toBe("2027-04-03T19:00:00.000Z");
      // New York, 14 Mar 2027 change: 19:00 EST = 00:00Z next day, 19:00 EDT = 23:00Z
      expect(iso("2027-03-13T19:00", "America/New_York")).toBe("2027-03-14T00:00:00.000Z");
      expect(iso("2027-03-14T19:00", "America/New_York")).toBe("2027-03-14T23:00:00.000Z");
    });

    test("times right next to a DST change convert exactly", () => {
      // Belgrade springs forward 28 Mar 2027 02:00 -> 03:00 (01:00 UTC)
      expect(zonedLocalToUtc("2027-03-28T01:30", "Europe/Belgrade").toISOString()).toBe("2027-03-28T00:30:00.000Z");
      expect(zonedLocalToUtc("2027-03-28T03:30", "Europe/Belgrade").toISOString()).toBe("2027-03-28T01:30:00.000Z");
      // 02:30 doesn't exist that day: resolves to just after the gap (03:30)
      expect(utcToZonedLocal(zonedLocalToUtc("2027-03-28T02:30", "Europe/Belgrade"), "Europe/Belgrade")).toBe("2027-03-28T03:30");
      // Falls back 31 Oct 2027 03:00 -> 02:00: 02:30 happens twice, either is a valid answer
      const ambiguous = zonedLocalToUtc("2027-10-31T02:30", "Europe/Belgrade").toISOString();
      expect(["2027-10-31T00:30:00.000Z", "2027-10-31T01:30:00.000Z"]).toContain(ambiguous);
      expect(utcToZonedLocal(ambiguous, "Europe/Belgrade")).toBe("2027-10-31T02:30");
    });

    test("changing the timezone keeps the typed clock time", () => {
      expect(iso("2027-05-20T18:00", "UTC")).toBe("2027-05-20T18:00:00.000Z");
      expect(iso("2027-05-20T18:00", "Europe/Athens")).toBe("2027-05-20T15:00:00.000Z");
      expect(iso("2027-05-20T18:00", "America/Los_Angeles")).toBe("2027-05-21T01:00:00.000Z");
    });

    test("'date in the past' compares both sides in the event zone", () => {
      const now = new Date("2027-01-01T12:00:00.000Z");
      // 13:30 Belgrade = 12:30Z: still ahead
      expect(isZonedLocalInPast("2027-01-01T13:30", "Europe/Belgrade", now)).toBe(false);
      // 12:30 Tokyo = 03:30Z: already past
      expect(isZonedLocalInPast("2027-01-01T12:30", "Asia/Tokyo", now)).toBe(true);
      // 07:00 Los Angeles = 15:00Z: ahead, even though 07:00 < 12:00
      expect(isZonedLocalInPast("2027-01-01T07:00", "America/Los_Angeles", now)).toBe(false);
      expect(isZonedLocalInPast("", "UTC", now)).toBe(false);
    });
  });
}
