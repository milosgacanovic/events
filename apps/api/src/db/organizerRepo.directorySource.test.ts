import { describe, expect, it, vi } from "vitest";

import { createOrganizer, listIndexableHostsForSitemap, updateOrganizer } from "./organizerRepo";

/** A pool whose client records every query; returns one row for update/insert. */
function recordingPool(rows: Record<string, unknown>[] = [{ id: "o1", slug: "ecstatic-dance" }]) {
  const queries: Array<{ sql: string; values: unknown[] }> = [];
  const client = {
    query: vi.fn(async (sql: string, values: unknown[] = []) => {
      queries.push({ sql, values });
      return /^\s*(update|insert|select)/i.test(sql) ? { rows, rowCount: rows.length } : { rows: [], rowCount: 0 };
    }),
    release: vi.fn(),
  };
  const pool = { connect: vi.fn(async () => client), query: client.query };
  return { pool: pool as never, queries };
}

function organizerUpdateSql(queries: Array<{ sql: string; values: unknown[] }>) {
  const q = queries.find((x) => /update organizers set/i.test(x.sql));
  if (!q) throw new Error("no organizers update issued");
  return q;
}

describe("organizers.is_directory_source", () => {
  it("an importer-style update (no flag in the input) never writes the column", async () => {
    const { pool, queries } = recordingPool();
    // The exact field set POST /admin/organizers/upsert-external sends.
    await updateOrganizer(pool, "o1", {
      name: "Ecstatic Dance",
      websiteUrl: "https://ecstaticdance.org",
      externalUrl: null,
      descriptionJson: {},
      descriptionHtml: null,
      tags: [],
      languages: [],
      imageUrl: null,
      avatarPath: null,
      city: null,
      countryCode: null,
      status: "published",
      externalSource: "dr-importer:ecstaticdance",
      externalId: "8963a662957c07c03a93d04bc8aff5d2cc4a8283",
    });
    expect(organizerUpdateSql(queries).sql).not.toMatch(/is_directory_source/);
  });

  it("an admin update writes the flag either way", async () => {
    for (const value of [true, false]) {
      const { pool, queries } = recordingPool();
      await updateOrganizer(pool, "o1", { isDirectorySource: value });
      const q = organizerUpdateSql(queries);
      expect(q.sql).toMatch(/is_directory_source = \$\d+/);
      expect(q.values).toContain(value);
    }
  });

  it("a new host defaults to false", async () => {
    const { pool, queries } = recordingPool();
    await createOrganizer(pool, {
      name: "New host",
      descriptionJson: {},
      tags: [],
      languages: [],
      status: "draft",
    });
    const insert = queries.find((x) => /insert into organizers/i.test(x.sql))!;
    expect(insert.sql).toMatch(/is_directory_source/);
    expect(insert.values[insert.values.length - 1]).toBe(false);
  });

  it("the hosts sitemap leaves out a flagged host that would otherwise be indexable", async () => {
    const base = {
      status: "published",
      updated_at: new Date("2026-12-01T00:00:00Z"),
      description_html: null,
      description_json: {},
      has_upcoming: true,
      last_start: new Date("2026-12-01T00:00:00Z"),
    };
    const rows = [
      { ...base, id: "a", slug: "ecstatic-dance", is_directory_source: true },
      { ...base, id: "b", slug: "real-host", is_directory_source: false },
    ];
    const pool = { query: vi.fn(async (_sql: string, _values?: unknown[]) => ({ rows })) };
    const items = await listIndexableHostsForSitemap(pool as never, new Date("2026-12-10T00:00:00Z"));
    expect(items.map((i) => i.slug)).toEqual(["real-host"]);
    expect(pool.query.mock.calls[0][0]).toMatch(/o\.is_directory_source/);
  });
});
