/**
 * Profile going/saved lists and tab counts, run against Postgres on
 * session-local temp tables that shadow the real ones (no real data is read or
 * written). Skipped unless SERIES_SQL_TEST_DATABASE_URL is set (see
 * seriesTimeFields.test.ts).
 *
 * Regression: these queries used to filter occurrences on status = 'active',
 * a value the status check never allows ('published' | 'cancelled'), so the
 * next date was always empty and the saves/RSVPs counts were always 0.
 */
import { randomUUID } from "node:crypto";

import { Pool, type PoolClient } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { getProfileCounts } from "./profileCountsRepo";
import { listUserRsvps } from "./rsvpRepo";
import { listSavedEvents } from "./savedEventRepo";

const url = process.env.SERIES_SQL_TEST_DATABASE_URL;

describe.skipIf(!url)("profile going/saved lists and counts (Postgres)", () => {
  let pool: Pool;
  let client: PoolClient;
  const userId = randomUUID();
  const sub = "kc-sub-1";

  beforeAll(async () => {
    pool = new Pool({ connectionString: url, max: 1 });
    client = await pool.connect();
    await client.query(`
      create temp table users (id uuid primary key, keycloak_sub text);
      create temp table events (
        id uuid primary key, title text, slug text, status text, single_start_at timestamptz,
        single_end_at timestamptz, event_timezone text, date_only boolean default false, cover_image_path text
      );
      create temp table event_occurrences (
        id uuid primary key default gen_random_uuid(), event_id uuid, starts_at_utc timestamptz,
        ends_at_utc timestamptz, status text check (status in ('published', 'cancelled'))
      );
      create temp table saved_events (
        id uuid primary key default gen_random_uuid(), user_id uuid, event_id uuid, occurrence_id uuid,
        scope text default 'event', created_at timestamptz default now()
      );
      create temp table event_rsvps (
        id uuid primary key default gen_random_uuid(), user_id uuid, event_id uuid, occurrence_id uuid,
        created_at timestamptz default now()
      );
      create temp table user_alerts (user_id uuid, unsubscribed_at timestamptz);
      create temp table comments (user_id uuid);
    `);
  });

  afterAll(async () => {
    client?.release();
    await pool?.end();
  });

  beforeEach(async () => {
    await client.query("truncate users, events, event_occurrences, saved_events, event_rsvps, user_alerts, comments");
    await client.query("insert into users values ($1, $2)", [userId, sub]);
  });

  /** Event with occurrences given as [start, end] offsets in hours from now. */
  async function addEvent(slug: string, occ: Array<[number, number, string?]>): Promise<{ id: string; occIds: string[] }> {
    const id = randomUUID();
    await client.query(
      `insert into events (id, title, slug, status, event_timezone) values ($1, $2, $2, 'published', 'UTC')`,
      [id, slug],
    );
    const occIds: string[] = [];
    for (const [s, e, status] of occ) {
      const r = await client.query<{ id: string }>(
        `insert into event_occurrences (event_id, starts_at_utc, ends_at_utc, status)
         values ($1, now() + make_interval(hours => $2), now() + make_interval(hours => $3), $4) returning id`,
        [id, s, e, status ?? "published"],
      );
      occIds.push(r.rows[0].id);
    }
    return { id, occIds };
  }

  it("saved list: next date is the next occurrence that has not ended (in progress counts)", async () => {
    const running = await addEvent("running", [[-1, 1], [167, 169]]);
    const weekly = await addEvent("weekly", [[-170, -168], [24, 26], [192, 194]]);
    const ended = await addEvent("ended", [[-5, -3]]);
    for (const e of [running, weekly, ended]) {
      await client.query("insert into saved_events (user_id, event_id) values ($1, $2)", [userId, e.id]);
    }
    const rows = await listSavedEvents(client as never, userId);
    // Sorted by next date; the ended one (no next date, no single start) falls back to when it was saved.
    expect(rows.map((r) => r.event_slug)).toEqual(["running", "ended", "weekly"]);
    const bySlug = Object.fromEntries(rows.map((r) => [r.event_slug, r]));
    expect(bySlug.running.next_occurrence_start).not.toBeNull();
    expect(new Date(bySlug.running.next_occurrence_end!).getTime()).toBeGreaterThan(Date.now());
    expect(new Date(bySlug.running.next_occurrence_start!).getTime()).toBeLessThan(Date.now());
    expect(new Date(bySlug.weekly.next_occurrence_start!).getTime()).toBeGreaterThan(Date.now() + 23 * 3600e3);
    expect(bySlug.ended.next_occurrence_start).toBeNull();
  });

  it("individually cancelled occurrences are skipped", async () => {
    const e = await addEvent("skip", [[2, 4, "cancelled"], [26, 28]]);
    await client.query("insert into saved_events (user_id, event_id) values ($1, $2)", [userId, e.id]);
    const [row] = await listSavedEvents(client as never, userId);
    expect(new Date(row.next_occurrence_start!).getTime()).toBeGreaterThan(Date.now() + 25 * 3600e3);
  });

  it("going list: the RSVP'd occurrence's start and end, plus the next occurrence", async () => {
    const e = await addEvent("class", [[-1, 1], [167, 169]]);
    await client.query("insert into event_rsvps (user_id, event_id, occurrence_id) values ($1, $2, $3)", [userId, e.id, e.occIds[1]]);
    await client.query("insert into event_rsvps (user_id, event_id) values ($1, $2)", [userId, e.id]);
    const rows = await listUserRsvps(client as never, userId);
    expect(rows).toHaveLength(2);
    const whole = rows.find((r) => r.occurrence_id === null)!;
    const one = rows.find((r) => r.occurrence_id !== null)!;
    expect(rows[0]).toBe(whole); // in progress, sorts first
    expect(whole.rsvp_occurrence_start).toBeNull();
    expect(new Date(whole.next_occurrence_end!).getTime()).toBeGreaterThan(Date.now());
    expect(new Date(one.rsvp_occurrence_end!).getTime()).toBeGreaterThan(Date.now() + 168 * 3600e3);
  });

  it("counts: saves and RSVPs with an occurrence that has not ended", async () => {
    const running = await addEvent("running", [[-1, 1]]);
    const later = await addEvent("later", [[48, 50]]);
    const ended = await addEvent("ended", [[-5, -3]]);
    const onlyCancelled = await addEvent("cancelled-occ", [[48, 50, "cancelled"]]);
    for (const e of [running, later, ended, onlyCancelled]) {
      await client.query("insert into saved_events (user_id, event_id) values ($1, $2)", [userId, e.id]);
    }
    await client.query("insert into event_rsvps (user_id, event_id) values ($1, $2)", [userId, running.id]);
    await client.query("insert into event_rsvps (user_id, event_id, occurrence_id) values ($1, $2, $3)", [userId, ended.id, ended.occIds[0]]);
    await client.query("insert into user_alerts values ($1, null), ($1, now())", [userId]);
    await client.query("insert into comments values ($1)", [userId]);

    expect(await getProfileCounts(client as never, sub)).toEqual({ saves: 2, rsvps: 1, follows: 1, comments: 1 });
    expect(await getProfileCounts(client as never, "unknown")).toEqual({ saves: 0, rsvps: 0, follows: 0, comments: 0 });
  });
});
