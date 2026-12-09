import { describe, expect, it } from "vitest";

import { buildDuplicateTemplate, isImportedSource, stripRruleBounds } from "./eventDuplicate";

describe("stripRruleBounds", () => {
  it("keeps a bare unbounded rule", () => {
    expect(stripRruleBounds("FREQ=WEEKLY;INTERVAL=1;BYDAY=TU")).toBe("FREQ=WEEKLY;INTERVAL=1;BYDAY=TU");
  });

  it("drops UNTIL and COUNT", () => {
    expect(stripRruleBounds("FREQ=WEEKLY;UNTIL=20261231T235959Z;BYDAY=TU")).toBe("FREQ=WEEKLY;BYDAY=TU");
    expect(stripRruleBounds("FREQ=MONTHLY;COUNT=6;BYMONTHDAY=1")).toBe("FREQ=MONTHLY;BYMONTHDAY=1");
  });

  it("drops EXDATE lines and the RRULE: prefix from multi-line rules", () => {
    const rule = "RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=FR;COUNT=10\nEXDATE:20261225T190000Z,20270101T190000Z";
    expect(stripRruleBounds(rule)).toBe("FREQ=WEEKLY;INTERVAL=2;BYDAY=FR");
  });

  it("returns null for an empty rule", () => {
    expect(stripRruleBounds(null)).toBeNull();
    expect(stripRruleBounds("  ")).toBeNull();
  });
});

function baseSource() {
  return {
    id: "00000000-0000-0000-0000-0000000000aa",
    slug: "ecstatic-dance-1st-3rd-sundays",
    title: "Ecstatic Dance - 1st & 3rd Sundays",
    description_json: { html: "<p>Come dance</p>", importMeta: { source_key: "x" } },
    external_source: null,
    external_id: null,
    externalSource: null,
    externalId: null,
    is_imported: false,
    import_source: null,
    detached_from_import: false,
    detached_at: null,
    detached_by_user_id: null,
    seriesId: "00000000-0000-0000-0000-0000000000bb",
    status: "published",
    schedule_kind: "single" as const,
    single_start_at: "2026-03-01T18:00:00.000Z",
    single_end_at: "2026-03-01T20:30:00.000Z",
    rrule: null,
    tags: ["ecstatic"],
    languages: ["en"],
    cover_image_path: "/uploads/cover.jpg",
    external_url: "https://example.org/tickets",
    visibility: "public",
    organizer_roles: [{ organizer_id: "o1", role_id: "r1", display_order: 0 }],
    location_id: "00000000-0000-0000-0000-0000000000cc",
    location: { id: "00000000-0000-0000-0000-0000000000cc", label: "Studio", formatted_address: "1 Main St", city: "Louisville", country_code: "us", lat: 38.2, lng: -85.7 },
    created_by_user_id: "u1",
    published_at: "2026-02-01T00:00:00.000Z",
  };
}

type Source = ReturnType<typeof baseSource>;

function source(overrides: Record<string, unknown> = {}): Source {
  return { ...baseSource(), ...overrides } as Source;
}

describe("buildDuplicateTemplate", () => {
  it("clears identity, status, series and import linkage", () => {
    const t = buildDuplicateTemplate(source({
      external_source: "dr-importer:feed",
      external_id: "123:20260301T180000Z",
      externalSource: "dr-importer:feed",
      externalId: "123:20260301T180000Z",
      is_imported: true,
      import_source: "feed",
      detached_from_import: true,
    }));
    expect(t).toMatchObject({
      id: "",
      slug: "",
      status: "draft",
      external_source: null,
      external_id: null,
      externalSource: null,
      externalId: null,
      is_imported: false,
      import_source: null,
      detached_from_import: false,
      seriesId: "",
      created_by_user_id: null,
      published_at: null,
    });
    expect(t.description_json).toEqual({ html: "<p>Come dance</p>" });
  });

  it("keeps everything the organizer authored, title unchanged", () => {
    const t = buildDuplicateTemplate(source());
    expect(t.title).toBe("Ecstatic Dance - 1st & 3rd Sundays");
    expect(t.tags).toEqual(["ecstatic"]);
    expect(t.languages).toEqual(["en"]);
    expect(t.cover_image_path).toBe("/uploads/cover.jpg");
    expect(t.external_url).toBe("https://example.org/tickets");
    expect(t.organizer_roles).toHaveLength(1);
    expect(t.location?.formatted_address).toBe("1 Main St");
    expect(t.single_start_at).toBe("2026-03-01T18:00:00.000Z");
    expect(t.single_end_at).toBe("2026-03-01T20:30:00.000Z");
  });

  it("strips bounds from a recurring rule", () => {
    const t = buildDuplicateTemplate(source({
      schedule_kind: "recurring",
      rrule: "RRULE:FREQ=WEEKLY;BYDAY=TU;UNTIL=20261201T000000Z\nEXDATE:20261110T190000Z",
    }));
    expect(t.rrule).toBe("FREQ=WEEKLY;BYDAY=TU");
  });

  it("reports which sources may share their series", () => {
    expect(buildDuplicateTemplate(source()).duplicate).toEqual({
      sourceEventId: "00000000-0000-0000-0000-0000000000aa",
      sourceSlug: "ecstatic-dance-1st-3rd-sundays",
      sourceTitle: "Ecstatic Dance - 1st & 3rd Sundays",
      canJoinSeries: true,
    });
    expect(buildDuplicateTemplate(source({ is_imported: true })).duplicate.canJoinSeries).toBe(false);
    // Detached imports keep their importer series id: never shareable.
    expect(isImportedSource({ is_imported: true, external_source: "dr-importer:x" })).toBe(true);
    expect(isImportedSource({ is_imported: false, external_source: null, external_id: null })).toBe(false);
  });
});
