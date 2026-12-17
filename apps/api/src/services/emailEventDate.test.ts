import { describe, expect, it } from "vitest";

import { renderAlertDigestEmail } from "./alertEmailTemplate";
import { formatEmailEventDate } from "./emailEventDate";
import { renderSavedSearchDigestEmail } from "./savedSearchEmailTemplate";

// Berlin date-only events: first day 00:00 local, last day 23:59 local.
const ONE_DAY = { startsAtUtc: "2026-12-16T23:00:00.000Z", endsAtUtc: "2026-12-17T22:59:00.000Z", eventTimezone: "Europe/Berlin", dateOnly: true };
const MULTI_DAY = { ...ONE_DAY, endsAtUtc: "2026-12-20T22:59:00.000Z" };
const TIMED = { startsAtUtc: new Date("2026-12-17T17:00:00Z"), endsAtUtc: new Date("2026-12-17T20:00:00Z"), eventTimezone: "Europe/Berlin", dateOnly: false };

const occurrence = (when: typeof ONE_DAY | typeof TIMED) => ({
  eventId: "00000000-0000-0000-0000-000000000001",
  eventSlug: "retreat",
  eventTitle: "Retreat",
  city: "Berlin",
  countryCode: "de",
  ...when,
});
const alertHtml = (when: typeof ONE_DAY | typeof TIMED) =>
  renderAlertDigestEmail({
    userDisplayName: null, organizerName: "Host", organizerSlug: "host", locationLabel: null, radiusKm: 50,
    unsubscribeToken: "11111111-1111-1111-1111-111111111111", occurrences: [occurrence(when)],
  }).html;
const savedHtml = (when: typeof ONE_DAY | typeof TIMED) =>
  renderSavedSearchDigestEmail({
    userDisplayName: null, searchLabel: null, filterSummary: "", filterUrl: "https://events.danceresource.org/events",
    unsubscribeToken: "11111111-1111-1111-1111-111111111111", events: [occurrence(when)], totalMatches: 1,
  }).html;
const TIME_OR_ZONE = /\d{1,2}:\d{2}|\b(AM|PM|GMT|UTC|CET)\b/;

describe("e-mail event date", () => {
  it("date-only, one day: the date, no time, no zone", () => {
    expect(formatEmailEventDate(ONE_DAY)).toBe("Thu, Dec 17, 2026");
  });

  it("date-only, several days: first to last day of the event's own calendar", () => {
    expect(formatEmailEventDate(MULTI_DAY)).toBe("Dec 17 – Dec 20, 2026");
    expect(formatEmailEventDate({ ...ONE_DAY, startsAtUtc: "2026-12-29T23:00:00.000Z", endsAtUtc: "2027-01-02T22:59:00.000Z" }))
      .toBe("Dec 30, 2026 – Jan 2, 2027");
    // Without an end: just the first day.
    expect(formatEmailEventDate({ ...ONE_DAY, endsAtUtc: null })).toBe("Thu, Dec 17, 2026");
  });

  it("date-only days do not depend on the server's timezone (Pacific event, 00:00 local)", () => {
    expect(formatEmailEventDate({ startsAtUtc: "2026-12-17T10:00:00.000Z", endsAtUtc: "2026-12-21T09:59:00.000Z", eventTimezone: "Pacific/Honolulu", dateOnly: true }))
      .toBe("Dec 17 – Dec 20, 2026");
  });

  it("timed events keep date, time and zone", () => {
    expect(formatEmailEventDate(TIMED)).toMatch(/^Thu, Dec 17, 2026, 6:00\s?PM/);
  });

  it("both e-mails: date-only rows show no time and no zone; timed rows still do", () => {
    for (const render of [alertHtml, savedHtml]) {
      expect(render(ONE_DAY)).toContain("Thu, Dec 17, 2026");
      expect(render(MULTI_DAY)).toContain("Dec 17 – Dec 20, 2026");
      const dateCell = (html: string) => html.match(/Dec 1[0-9][^<]*/)?.[0] ?? "";
      expect(dateCell(render(ONE_DAY))).not.toMatch(TIME_OR_ZONE);
      expect(dateCell(render(MULTI_DAY))).not.toMatch(TIME_OR_ZONE);
      expect(dateCell(render(TIMED))).toMatch(TIME_OR_ZONE);
    }
  });
});
