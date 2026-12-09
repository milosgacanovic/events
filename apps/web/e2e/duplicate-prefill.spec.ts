// Pure unit checks for the Manage "Duplicate" prefill helpers (no browser).
// The logged-in UI flow needs a Keycloak account, which this suite doesn't
// have; the server rules are covered by apps/api/src/routes/events.duplicate.test.ts.
process.env.TZ = "UTC";

import { expect, test } from "@playwright/test";

import {
  DEFAULT_JOIN_SERIES,
  applyDuplicateDate,
  duplicateFormState,
  duplicateOfPayload,
  type DuplicateTemplateResponse,
} from "../components/manage/EventFormTypes";

function template(overrides: Partial<DuplicateTemplateResponse> = {}): DuplicateTemplateResponse {
  return {
    id: "",
    slug: "",
    title: "Test Event",
    description_json: { html: "<p>Hi</p>" },
    attendance_mode: "in_person",
    online_url: null,
    external_url: null,
    external_source: null,
    external_id: null,
    seriesId: "",
    practice_category_id: "cat",
    practice_subcategory_id: null,
    event_format_id: null,
    tags: ["ecstatic"],
    languages: ["en"],
    schedule_kind: "single",
    event_timezone: "UTC",
    single_start_at: "2027-04-15T18:00:00.000Z",
    single_end_at: "2027-04-15T21:00:00.000Z",
    rrule: null,
    rrule_dtstart_local: null,
    duration_minutes: null,
    visibility: "public",
    status: "draft",
    cover_image_path: "/uploads/c.jpg",
    is_imported: false,
    import_source: null,
    detached_from_import: false,
    detached_at: null,
    organizer_roles: [{ organizer_id: "o1", role_id: "r1", display_order: 0 }],
    location_id: "loc",
    location: { id: "loc", label: "Studio", formatted_address: "Athens", city: "Athens", country_code: "gr", lat: 37.9, lng: 23.7 },
    duplicate: { sourceEventId: "src", sourceSlug: "test-event", sourceTitle: "Test Event", canJoinSeries: true },
    ...overrides,
  };
}

test.describe("duplicate prefill", () => {
  test("single event: date empty, times and content kept", () => {
    const { state, info } = duplicateFormState(template());
    expect(state.singleStartAt).toBe("");
    expect(state.singleEndAt).toBe("");
    expect(state.id).toBe("");
    expect(state.slug).toBe("");
    expect(state.status).toBe("draft");
    expect(state.title).toBe("Test Event");
    expect(state.tags).toBe("ecstatic");
    expect(state.locationId).toBe("loc");
    expect(state.organizerRoles).toHaveLength(1);
    expect(info).toMatchObject({ startTime: "18:00", endTime: "21:00", dayOffset: 0 });
    expect(applyDuplicateDate("2027-05-20", info)).toEqual({ start: "2027-05-20T18:00", end: "2027-05-20T21:00" });
  });

  test("multi-day event keeps its length when the new date is picked", () => {
    const { info } = duplicateFormState(template({
      single_start_at: "2027-04-15T18:00:00.000Z",
      single_end_at: "2027-04-17T12:00:00.000Z",
    }));
    expect(info.dayOffset).toBe(2);
    expect(applyDuplicateDate("2027-12-30", info)).toEqual({ start: "2027-12-30T18:00", end: "2028-01-01T12:00" });
  });

  test("recurring event: pattern and duration kept, first date empty, time kept", () => {
    const { state, info } = duplicateFormState(template({
      schedule_kind: "recurring",
      single_start_at: null,
      single_end_at: null,
      rrule: "FREQ=WEEKLY;BYDAY=TH",
      rrule_dtstart_local: "2026-11-12T19:45:00.000Z",
      duration_minutes: 120,
    }));
    expect(state.scheduleKind).toBe("recurring");
    expect(state.rrule).toBe("FREQ=WEEKLY;BYDAY=TH");
    expect(state.rruleDtstartLocal).toBe("");
    expect(state.durationMinutes).toBe("120");
    expect(info.startTime).toBe("19:45");
  });

  test("imported source: no import linkage and series opt-in is forced off", () => {
    const { state, info } = duplicateFormState(template({
      duplicate: { sourceEventId: "src", sourceSlug: "x", sourceTitle: "X", canJoinSeries: false },
    }));
    expect(state.isImported).toBe(false);
    expect(state.externalSource).toBe("");
    expect(state.externalId).toBe("");
    expect(state.seriesId).toBe("");
    expect(duplicateOfPayload(info, true)).toEqual({ duplicateOf: { sourceEventId: "src", joinSeries: false } });
  });

  test("series checkbox starts unticked: a copy is standalone by default", () => {
    const { info } = duplicateFormState(template());
    expect(DEFAULT_JOIN_SERIES).toBe(false);
    expect(duplicateOfPayload(info, DEFAULT_JOIN_SERIES)).toEqual({ duplicateOf: { sourceEventId: "src", joinSeries: false } });
  });

  test("series checkbox: ticked joins, unticked does not", () => {
    const { info } = duplicateFormState(template());
    expect(duplicateOfPayload(info, true).duplicateOf.joinSeries).toBe(true);
    expect(duplicateOfPayload(info, false).duplicateOf.joinSeries).toBe(false);
  });
});
