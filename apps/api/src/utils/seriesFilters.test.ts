import { describe, expect, it } from "vitest";

import { buildSeriesMeiliFilters, isDefaultListing, type SeriesFilterInput } from "./seriesFilters";

const base: SeriesFilterInput = {
  fromUtc: "2026-04-01T00:00:00.000Z",
  toUtc: "2026-04-30T23:59:59.999Z",
  tags: [],
  languages: [],
  selectedEventDatePresets: [],
};

describe("buildSeriesMeiliFilters", () => {
  it("emits an upcoming_dates IN list spanning every UTC day in [from, to]", () => {
    const filters = buildSeriesMeiliFilters(base);
    expect(filters[0]).toMatch(/^upcoming_dates IN \["2026-04-01",.*,"2026-04-30"\]$/);
    // April has 30 days; one entry per day.
    const inList = filters[0]!.match(/"\d{4}-\d{2}-\d{2}"/g) ?? [];
    expect(inList).toHaveLength(30);
  });

  it("emits only the date list and the end-time clause when no other inputs are set", () => {
    const filters = buildSeriesMeiliFilters({ ...base, nowMs: 1000 });
    expect(filters).toHaveLength(2);
    expect(filters[1]).toBe("(last_upcoming_end_ts > 1000 OR last_upcoming_end_ts NOT EXISTS)");
  });

  it("falls back to earliest_upcoming_ts when range exceeds 400 days", () => {
    const filters = buildSeriesMeiliFilters({
      ...base,
      fromUtc: "1970-01-01T00:00:00.000Z",
      toUtc: "2027-01-01T00:00:00.000Z",
    });
    expect(filters[0]).toBe(`earliest_upcoming_ts <= ${Date.parse("2027-01-01T00:00:00.000Z")}`);
    expect(filters.some((f) => f.startsWith("upcoming_dates IN"))).toBe(false);
  });

  describe("upcoming = not ended; default listing = what is coming up", () => {
    const now = Date.parse("2026-12-16T22:00:00.000Z");
    const defaultInput: SeriesFilterInput = {
      fromUtc: "2026-12-16T22:00:00.000Z",
      toUtc: "2027-12-16T22:00:00.000Z",
      tags: [],
      languages: [],
      selectedEventDatePresets: [],
      nowMs: now,
    };

    it("default listing (from = now, no chip, no date filter) filters on listed_until_ts", () => {
      expect(isDefaultListing(defaultInput)).toBe(true);
      const filters = buildSeriesMeiliFilters(defaultInput);
      expect(filters).toContain(`(listed_until_ts > ${now} OR listed_until_ts NOT EXISTS)`);
      expect(filters.join(" ")).not.toContain("last_upcoming_end_ts");
    });

    it("a 'from' instant starts the date list one day early (local today can trail UTC)", () => {
      const filters = buildSeriesMeiliFilters(defaultInput);
      expect(filters[0]).toMatch(/^upcoming_dates IN \["2026-12-15","2026-12-16",/);
    });

    it("other filters (practice, country) keep the default listing", () => {
      const input = { ...defaultInput, practiceCategoryIds: ["p"], countryCodes: ["de"] };
      expect(isDefaultListing(input)).toBe(true);
      expect(buildSeriesMeiliFilters(input).join(" ")).toContain("listed_until_ts");
    });

    it("a chip switches to last_upcoming_end_ts (events in progress count)", () => {
      const input = { ...defaultInput, selectedEventDatePresets: ["today" as const] };
      expect(isDefaultListing(input)).toBe(false);
      const filters = buildSeriesMeiliFilters(input);
      expect(filters).toContain(`(last_upcoming_end_ts > ${now} OR last_upcoming_end_ts NOT EXISTS)`);
      expect(filters).toContain('(event_date_buckets = "today")');
    });

    it("a visitor-picked date is matched date for date, with in-progress events", () => {
      const input = {
        ...defaultInput,
        fromUtc: "2026-12-18T00:00:00.000Z",
        toUtc: "2026-12-18T23:59:59.999Z",
      };
      expect(isDefaultListing(input)).toBe(false);
      const filters = buildSeriesMeiliFilters(input);
      expect(filters[0]).toBe('upcoming_dates IN ["2026-12-18"]');
      expect(filters[1]).toContain("last_upcoming_end_ts");
    });

    it("only a 'to' date picked: still a date filter", () => {
      const input = { ...defaultInput, toUtc: "2026-12-20T23:59:59.999Z" };
      expect(isDefaultListing(input)).toBe(false);
      expect(buildSeriesMeiliFilters(input)[0]).toBe(
        'upcoming_dates IN ["2026-12-15","2026-12-16","2026-12-17","2026-12-18","2026-12-19","2026-12-20"]',
      );
    });

    it("includeInProgress (host page) switches to last_upcoming_end_ts", () => {
      const input = { ...defaultInput, includeInProgress: true };
      expect(isDefaultListing(input)).toBe(false);
      expect(buildSeriesMeiliFilters(input).join(" ")).toContain("last_upcoming_end_ts");
    });

    it("includePast (range over 400 days) keeps the legacy bound, no end-time clause", () => {
      const filters = buildSeriesMeiliFilters({ ...defaultInput, fromUtc: "1970-01-01T00:00:00.000Z" });
      expect(filters[0]).toMatch(/^earliest_upcoming_ts <= /);
      expect(filters.join(" ")).not.toMatch(/listed_until_ts|last_upcoming_end_ts/);
    });
  });

  it("joins date-preset chips with OR", () => {
    const filters = buildSeriesMeiliFilters({
      ...base,
      selectedEventDatePresets: ["today", "tomorrow"],
    });
    expect(filters).toContain('(event_date_buckets = "today" OR event_date_buckets = "tomorrow")');
  });

  it("emits scalar equality for a single practiceCategoryId", () => {
    const filters = buildSeriesMeiliFilters({
      ...base,
      practiceCategoryIds: ["abc"],
    });
    expect(filters).toContain('practice_category_id = "abc"');
  });

  it("joins multi-value practiceCategoryIds with OR and parens", () => {
    const filters = buildSeriesMeiliFilters({
      ...base,
      practiceCategoryIds: ["a", "b"],
    });
    expect(filters).toContain('(practice_category_id = "a" OR practice_category_id = "b")');
  });

  it("lowercases and trims countryCodes", () => {
    const filters = buildSeriesMeiliFilters({ ...base, countryCodes: [" US "] });
    expect(filters).toContain('country_code = "us"');
  });

  it("drops empty countryCode entries", () => {
    const filters = buildSeriesMeiliFilters({ ...base, countryCodes: ["", "  "] });
    expect(filters.some((f) => f.includes("country_code"))).toBe(false);
  });

  it("emits _geoRadius only when all three geo fields are present", () => {
    const withAll = buildSeriesMeiliFilters({
      ...base,
      geoLat: 10,
      geoLng: 20,
      geoRadius: 5000,
    });
    expect(withAll).toContain("_geoRadius(10, 20, 5000)");

    const withPartial = buildSeriesMeiliFilters({ ...base, geoLat: 10 });
    expect(withPartial.some((f) => f.includes("_geoRadius"))).toBe(false);
  });

  it("emits _geoBoundingBox with top-right then bottom-left", () => {
    const filters = buildSeriesMeiliFilters({
      ...base,
      bbox: { south: 1, west: 2, north: 3, east: 4 },
    });
    expect(filters).toContain("_geoBoundingBox([3, 4], [1, 2])");
  });

  it("emits has_geo as a boolean literal (no quotes)", () => {
    const t = buildSeriesMeiliFilters({ ...base, hasGeo: true });
    const f = buildSeriesMeiliFilters({ ...base, hasGeo: false });
    expect(t).toContain("has_geo = true");
    expect(f).toContain("has_geo = false");
  });

  it("single tag and multiple tag filters render correctly", () => {
    const single = buildSeriesMeiliFilters({ ...base, tags: ["barefoot"] });
    expect(single).toContain('tags = "barefoot"');
    const multi = buildSeriesMeiliFilters({ ...base, tags: ["a", "b"] });
    expect(multi).toContain('(tags = "a" OR tags = "b")');
  });

  it("escapes values that contain quotes via JSON.stringify", () => {
    const filters = buildSeriesMeiliFilters({ ...base, tags: ['he said "hi"'] });
    expect(filters).toContain('tags = "he said \\"hi\\""');
  });

  it("includes organizerId when present, omits when absent", () => {
    expect(buildSeriesMeiliFilters({ ...base, organizerId: "org-1" }))
      .toContain('organizer_ids = "org-1"');
    expect(buildSeriesMeiliFilters(base).some((f) => f.includes("organizer_ids")))
      .toBe(false);
  });
});
