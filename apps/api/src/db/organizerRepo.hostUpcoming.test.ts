import { describe, expect, it } from "vitest";

import { selectHostUpcomingEvents, type HostUpcomingCandidate } from "./organizerRepo";

const DAY = 24 * 60 * 60 * 1000;

function row(i: number, overrides: Partial<HostUpcomingCandidate> = {}): HostUpcomingCandidate {
  return {
    slug: `event-${String(i).padStart(4, "0")}`,
    title: `Event ${i}`,
    status: "published",
    visibility: "public",
    event_timezone: "UTC",
    // one-off events spread over the next ~10 months
    next_start: new Date(Date.now() + DAY + i * 6 * 60 * 60 * 1000),
    sibling_count: 1,
    series_next_start: null,
    is_host_event: true,
    ...overrides,
  };
}

describe("selectHostUpcomingEvents", () => {
  it("links every indexable upcoming event, with no 500 cap", () => {
    const rows = Array.from({ length: 1200 }, (_, i) => row(i));
    const out = selectHostUpcomingEvents(rows);
    expect(out).toHaveLength(1200);
    expect(out[0]!.slug).toBe("event-0000");
    expect(out[1199]!.slug).toBe("event-1199");
  });

  it("sorts soonest first, ties by slug", () => {
    const at = new Date(Date.now() + 2 * DAY);
    const out = selectHostUpcomingEvents([
      row(3, { next_start: new Date(Date.now() + 5 * DAY) }),
      row(2, { slug: "b", next_start: at }),
      row(1, { slug: "a", next_start: at }),
    ]);
    expect(out.map((e) => e.slug)).toEqual(["a", "b", "event-0003"]);
  });

  it("keeps the sitemap predicate: drops non-host, unpublished, past and far-off series siblings", () => {
    const seriesNext = new Date(Date.now() + DAY);
    const out = selectHostUpcomingEvents([
      row(1),
      row(2, { is_host_event: false }),
      row(3, { status: "draft" }),
      row(4, { visibility: "unlisted" }),
      row(5, { next_start: null }),
      // weekly sibling beyond the 60-day window (noindex): left out
      row(6, { sibling_count: 30, series_next_start: seriesNext, next_start: new Date(Date.now() + 90 * DAY) }),
      // the series' earliest upcoming sibling: kept
      row(7, { sibling_count: 30, series_next_start: seriesNext, next_start: seriesNext }),
    ]);
    expect(out.map((e) => e.slug)).toEqual(["event-0007", "event-0001"]);
  });

  it("maps to the API shape", () => {
    const start = new Date("2027-01-03T09:00:00.000Z");
    const end = new Date("2027-01-03T11:00:00.000Z");
    const [first] = selectHostUpcomingEvents([row(1, {
      next_start: start, next_end: end, sibling_count: 1, event_timezone: "Africa/Casablanca", date_only: true,
    })]);
    expect(first).toEqual({
      slug: "event-0001",
      title: "Event 1",
      next_starts_at_utc: "2027-01-03T09:00:00.000Z",
      next_ends_at_utc: "2027-01-03T11:00:00.000Z",
      event_timezone: "Africa/Casablanca",
      date_only: true,
    });
  });
});
