/**
 * The host page's past list and the thin-host rule, run against Postgres on
 * session-local temp tables that shadow the real ones (no real data is read or
 * written). Skipped unless SERIES_SQL_TEST_DATABASE_URL is set (see
 * seriesTimeFields.test.ts).
 *
 * Regression: the list was built from event_occurrences, which the nightly
 * refresh empties 30 days after the start, so hosts lost their history and
 * became noindex.
 */
import { randomUUID } from "node:crypto";

import { Pool, type PoolClient } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { isOrganizerIndexable, listOrganizerPastOccurrences } from "./organizerRepo";

const url = process.env.SERIES_SQL_TEST_DATABASE_URL;

describe.skipIf(!url)("host page past events (Postgres)", () => {
  let pool: Pool;
  let client: PoolClient;
  const host = randomUUID();

  beforeAll(async () => {
    pool = new Pool({ connectionString: url, max: 1 });
    client = await pool.connect();
    await client.query(`
      create temp table organizers (
        id uuid primary key, slug text, status text, updated_at timestamptz default now(), description_html text,
        description_json jsonb default '{}', is_directory_source boolean default false
      );
      create temp table events (
        id uuid primary key, series_id uuid, title text, slug text, status text, visibility text, schedule_kind text,
        single_start_at timestamptz, single_end_at timestamptz, rrule text, rrule_dtstart_local timestamptz,
        duration_minutes int, event_timezone text, date_only boolean default false, cover_image_path text,
        attendance_mode text, languages text[], tags text[], practice_category_id uuid, created_at timestamptz
      );
      create temp table event_occurrences (
        id uuid primary key default gen_random_uuid(), event_id uuid, starts_at_utc timestamptz, ends_at_utc timestamptz
      );
      create temp table event_organizers (event_id uuid, organizer_id uuid, role_id uuid default gen_random_uuid());
      create temp table event_locations (event_id uuid, location_id uuid);
      create temp table locations (id uuid, city text, country_code text);
    `);
  });

  afterAll(async () => {
    client?.release();
    await pool?.end();
  });

  beforeEach(async () => {
    await client.query("truncate organizers, events, event_occurrences, event_organizers, event_locations, locations");
    await client.query("insert into organizers (id, slug, status) values ($1, 'host', 'published')", [host]);
  });

  type EventInput = {
    title?: string;
    start: string;
    end?: string;
    status?: string;
    visibility?: string;
    created?: string;
    rrule?: string;
  };

  async function addEvent(slug: string, input: EventInput, roles = 1): Promise<string> {
    const id = randomUUID();
    const recurring = Boolean(input.rrule);
    const end = input.end ?? new Date(Date.parse(input.start) + 2 * 3600_000).toISOString();
    await client.query(
      `insert into events (id, series_id, title, slug, status, visibility, schedule_kind, single_start_at,
         single_end_at, rrule, rrule_dtstart_local, duration_minutes, event_timezone, created_at)
       values ($1, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'Europe/Belgrade', $12)`,
      [
        id, input.title ?? slug, slug, input.status ?? "published", input.visibility ?? "public",
        recurring ? "recurring" : "single", recurring ? null : input.start, recurring ? null : end,
        input.rrule ?? null, recurring ? input.start : null, recurring ? 120 : null,
        input.created ?? "2026-01-01T00:00:00Z",
      ],
    );
    for (let i = 0; i < roles; i += 1) {
      await client.query("insert into event_organizers (event_id, organizer_id) values ($1, $2)", [id, host]);
    }
    return id;
  }

  const list = (page = 1, size = 10) => listOrganizerPastOccurrences(client as never, host, page, size);
  const slugs = async (page = 1, size = 10) => (await list(page, size)).rows.map((r) => r.event_slug);
  const indexable = () => isOrganizerIndexable(client as never, host);
  const iso = (value: unknown) => new Date(value as string).toISOString();

  it("lists events whose occurrences are gone, newest first, with no cutoff", async () => {
    await addEvent("spring", { start: "2026-04-25T16:00:00Z" });
    await addEvent("harvest", { start: "2026-06-10T14:30:00Z" });
    await addEvent("long-ago", { start: "2019-03-01T18:00:00Z" });
    const { rows, totalCount } = await list();
    expect(rows.map((r) => r.event_slug)).toEqual(["harvest", "spring", "long-ago"]);
    expect(totalCount).toBe(3);
    expect(iso(rows[1].starts_at_utc)).toBe("2026-04-25T16:00:00.000Z");
    expect(iso(rows[1].ends_at_utc)).toBe("2026-04-25T18:00:00.000Z");
    expect(await indexable()).toBe(true);
  });

  it("leaves out cancelled, archived, draft, unlisted, running and future events, and so does the noindex rule", async () => {
    const past = "2026-04-25T16:00:00Z";
    await addEvent("cancelled", { start: past, status: "cancelled" });
    await addEvent("archived", { start: past, status: "archived" });
    await addEvent("draft", { start: past, status: "draft" });
    await addEvent("unlisted", { start: past, visibility: "unlisted" });
    await addEvent("running", {
      start: new Date(Date.now() - 24 * 3600_000).toISOString(),
      end: new Date(Date.now() + 24 * 3600_000).toISOString(),
    });
    await addEvent("future", { start: new Date(Date.now() + 48 * 3600_000).toISOString() });
    expect(await list()).toEqual({ rows: [], totalCount: 0 });
    expect(await indexable()).toBe(false);
  });

  it("shows the same title and start once, linking to the event created first", async () => {
    const start = "2026-05-03T09:00:00Z";
    await addEvent("sunday-new", { title: "Sunday", start, created: "2026-03-02T00:00:00Z" });
    await addEvent("sunday-first", { title: "Sunday", start, created: "2026-02-01T00:00:00Z" });
    await addEvent("sunday-cancelled", { title: "Sunday", start, status: "cancelled", created: "2025-01-01T00:00:00Z" });
    await addEvent("sunday-other-day", { title: "Sunday", start: "2026-05-10T09:00:00Z" });
    await addEvent("other-title", { title: "Monday", start });
    const { rows, totalCount } = await list();
    expect(rows.map((r) => r.event_slug)).toEqual(["sunday-other-day", "other-title", "sunday-first"]);
    expect(totalCount).toBe(3);
  });

  it("an event linked to the host in two roles is one row", async () => {
    await addEvent("both-roles", { start: "2026-05-03T09:00:00Z" }, 2);
    expect(await slugs()).toEqual(["both-roles"]);
  });

  it("pages through merged rows without gaps or repeats", async () => {
    for (let i = 1; i <= 12; i += 1) {
      const start = `2026-05-${String(i).padStart(2, "0")}T09:00:00Z`;
      await addEvent(`e${i}`, { title: "Class", start });
      await addEvent(`e${i}-dup`, { title: "Class", start, created: "2026-02-01T00:00:00Z" });
    }
    const first = await list(1);
    const second = await list(2);
    expect([first.totalCount, first.rows.length, second.rows.length]).toEqual([12, 10, 2]);
    expect([...first.rows, ...second.rows].map((r) => r.event_slug)).toEqual(
      Array.from({ length: 12 }, (_, i) => `e${12 - i}`),
    );
  });

  it("a recurring event appears once: latest known past date, else its stored start", async () => {
    const rrule = "FREQ=WEEKLY;BYDAY=TU;UNTIL=20260707T235959Z";
    await addEvent("dates-gone", { start: "2026-05-12T19:00:00Z", rrule });
    const known = await addEvent("dates-known", { start: "2026-05-13T19:00:00Z", rrule });
    await client.query(
      `insert into event_occurrences (event_id, starts_at_utc, ends_at_utc) values
         ($1, '2026-06-02T19:00Z', '2026-06-02T21:00Z'), ($1, '2026-06-09T19:00Z', '2026-06-09T21:00Z'),
         ($1, now() + interval '1 day', now() + interval '2 days')`,
      [known],
    );
    const { rows, totalCount } = await list();
    expect(totalCount).toBe(2);
    expect(rows.map((r) => [r.event_slug, iso(r.starts_at_utc)])).toEqual([
      ["dates-known", "2026-06-09T19:00:00.000Z"],
      ["dates-gone", "2026-05-12T19:00:00.000Z"],
    ]);
  });
});
