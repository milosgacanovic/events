import {
  buildIcsContent,
  createEventSchema,
  dateOnlyCalendarDates,
  dateOnlyDays,
  dateOnlyJsonLdDates,
  googleCalendarDates,
  updateEventSchema,
} from "@dr-events/shared";
import { describe, expect, it, vi } from "vitest";

import { withDateOnly } from "../utils/eventResponse";
import { createEvent, updateEvent } from "./eventRepo";

const baseCreate = {
  title: "Retreat",
  descriptionJson: {},
  attendanceMode: "in_person" as const,
  practiceCategoryId: "11111111-1111-1111-1111-111111111111",
  scheduleKind: "single" as const,
  eventTimezone: "Pacific/Honolulu",
  singleStartAt: "2026-12-17T10:00:00.000Z", // 17 Dec 00:00 HST
  singleEndAt: "2026-12-21T09:59:00.000Z", // 20 Dec 23:59 HST
};

function insertParams(query: ReturnType<typeof vi.fn>): { sql: string; params: unknown[] } {
  const call = query.mock.calls.find((c) => typeof c[0] === "string" && c[0].includes("insert into events"));
  return { sql: call![0] as string, params: call![1] as unknown[] };
}

describe("dateOnly on create / PATCH", () => {
  const rows = { rows: [{ id: "00000000-0000-0000-0000-000000000010", slug: "retreat" }] };

  it("schema: optional boolean; omitted stays undefined on create and PATCH", () => {
    const created = createEventSchema.parse(baseCreate);
    expect(created.dateOnly).toBeUndefined();
    expect(createEventSchema.parse({ ...baseCreate, dateOnly: true }).dateOnly).toBe(true);
    expect(createEventSchema.safeParse({ ...baseCreate, dateOnly: "yes" }).success).toBe(false);
    expect(updateEventSchema.parse({ title: "x" }).dateOnly).toBeUndefined();
    expect(updateEventSchema.parse({ dateOnly: false }).dateOnly).toBe(false);
  });

  it("create without dateOnly writes false (existing behaviour)", async () => {
    const query = vi.fn().mockResolvedValue(rows);
    await createEvent({ query } as never, null, createEventSchema.parse(baseCreate));
    const { sql, params } = insertParams(query);
    expect(sql).toContain("date_only");
    expect(params[26]).toBe(false);
  });

  it("create with dateOnly writes true", async () => {
    const query = vi.fn().mockResolvedValue(rows);
    await createEvent({ query } as never, null, createEventSchema.parse({ ...baseCreate, dateOnly: true }));
    expect(insertParams(query).params[26]).toBe(true);
  });

  it("PATCH without dateOnly leaves the column alone; with it, sets it", async () => {
    const query = vi.fn().mockResolvedValue(rows);
    await updateEvent({ query } as never, "e1", updateEventSchema.parse({ title: "New title" }));
    expect(query.mock.calls[0][0] as string).not.toContain("date_only");

    const query2 = vi.fn().mockResolvedValue(rows);
    await updateEvent({ query: query2 } as never, "e1", updateEventSchema.parse({ dateOnly: true }));
    expect(query2.mock.calls[0][0] as string).toContain("date_only = $2");
    expect(query2.mock.calls[0][1]).toEqual(["e1", true]);
  });

  it("API output exposes camelCase dateOnly only", () => {
    const out = withDateOnly({ id: "e1", date_only: true });
    expect(out).toEqual({ id: "e1", dateOnly: true });
    expect(withDateOnly({ id: "e2" })).toEqual({ id: "e2", dateOnly: false });
  });
});

describe("date-only calendar days", () => {
  it("one-day event (Berlin): one day; JSON-LD start = end", () => {
    // 18 Dec 00:00 – 23:59 Berlin
    const start = "2026-12-17T23:00:00.000Z";
    const end = "2026-12-18T22:59:00.000Z";
    expect(dateOnlyDays(start, end, "Europe/Berlin")).toEqual({ firstDay: "2026-12-18", lastDay: "2026-12-18" });
    expect(dateOnlyJsonLdDates(start, end, "Europe/Berlin")).toEqual({ startDate: "2026-12-18", endDate: "2026-12-18" });
  });

  it("multi-day event (Honolulu 17–20 Dec): last day inclusive in JSON-LD, exclusive in calendars", () => {
    const { singleStartAt: s, singleEndAt: e } = baseCreate;
    expect(dateOnlyJsonLdDates(s, e, "Pacific/Honolulu")).toEqual({ startDate: "2026-12-17", endDate: "2026-12-20" });
    expect(dateOnlyCalendarDates(s, e, "Pacific/Honolulu")).toEqual({ start: "20261217", endExclusive: "20261221" });
  });

  it("an end at local midnight of the next day gives the same last day", () => {
    expect(dateOnlyDays("2026-12-17T10:00:00.000Z", "2026-12-21T10:00:00.000Z", "Pacific/Honolulu").lastDay).toBe("2026-12-20");
  });

  it("missing or non-positive end: one day", () => {
    expect(dateOnlyDays("2026-12-17T10:00:00.000Z", null, "Pacific/Honolulu")).toEqual({ firstDay: "2026-12-17", lastDay: "2026-12-17" });
    expect(dateOnlyDays("2026-12-17T10:00:00.000Z", "2026-12-17T10:00:00.000Z", "Pacific/Honolulu").lastDay).toBe("2026-12-17");
  });

  it("year boundary", () => {
    expect(dateOnlyCalendarDates("2026-12-30T23:00:00.000Z", "2027-01-02T22:59:00.000Z", "Europe/Berlin"))
      .toEqual({ start: "20261231", endExclusive: "20270103" });
  });
});

describe("add to calendar", () => {
  const base = {
    title: "Retreat, Big",
    startUtc: baseCreate.singleStartAt,
    endUtc: baseCreate.singleEndAt,
    timezone: "Pacific/Honolulu",
    location: "Hilo",
    description: "Line 1\nLine 2",
    url: "https://events.danceresource.org/events/retreat",
    uid: "e1",
  };

  it("date-only: all-day iCalendar entry covering first to last day", () => {
    const ics = buildIcsContent({ ...base, dateOnly: true });
    expect(ics).toContain("DTSTART;VALUE=DATE:20261217\r\n");
    expect(ics).toContain("DTEND;VALUE=DATE:20261221\r\n");
    expect(ics).not.toContain("TZID");
    expect(googleCalendarDates({ ...base, dateOnly: true })).toBe("20261217/20261221");
  });

  it("timed event: unchanged (local wall time with TZID, UTC instants for Google)", () => {
    const ics = buildIcsContent(base);
    expect(ics).toContain("DTSTART;TZID=Pacific/Honolulu:20261217T000000");
    expect(ics).toContain("DTEND;TZID=Pacific/Honolulu:20261220T235900");
    expect(ics).toContain("SUMMARY:Retreat\\, Big");
    expect(googleCalendarDates(base)).toBe("20261217T100000Z/20261221T095900Z");
  });
});
