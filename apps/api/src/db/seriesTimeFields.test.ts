/**
 * Runs the real time-fields SQL against Postgres, on session-local temp
 * tables named `events` / `event_occurrences` (temp tables shadow the real
 * ones, so no real data is read or written). Skipped unless
 * SERIES_SQL_TEST_DATABASE_URL points at a Postgres server, e.g.
 *
 *   SERIES_SQL_TEST_DATABASE_URL=postgres://user:pass@127.0.0.1:15432/db npx vitest run src/db/seriesTimeFields.test.ts
 *
 * Membership helpers mirror the Meili filters built by buildSeriesMeiliFilters
 * (asserted separately in seriesFilters.test.ts):
 *   default listing  → listed_until_ts > now and the date list matches
 *   chip             → event_date_buckets contains it and last_upcoming_end_ts > now
 *   visitor date     → upcoming_dates contains it and last_upcoming_end_ts > now
 */
import { randomUUID } from "node:crypto";

import { Pool, type PoolClient } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { HOST_PAGE_PAST_EVENT_SQL, HOST_PAGE_UPCOMING_OCCURRENCE_SQL } from "./organizerRepo";
import { seriesTimeFieldsCtes } from "./seriesTimeFields";

const url = process.env.SERIES_SQL_TEST_DATABASE_URL;

type TimeFields = {
  series_id: string;
  upcoming_dates: string[];
  event_date_buckets: string[];
  earliest_upcoming_ts: Date | null;
  earliest_upcoming_end_ts: Date | null;
  last_upcoming_end_ts: Date | null;
  listed_until_ts: Date | null;
  upcoming_count: number;
};

describe.skipIf(!url)("seriesTimeFieldsCtes (Postgres)", () => {
  let pool: Pool;
  let client: PoolClient;

  beforeAll(async () => {
    pool = new Pool({ connectionString: url, max: 1 });
    client = await pool.connect();
    await client.query(`
      create temp table events (
        id uuid primary key, series_id uuid not null, status text not null, event_timezone text not null
      );
      create temp table event_occurrences (
        id uuid primary key default gen_random_uuid(), event_id uuid not null, series_id uuid not null,
        starts_at_utc timestamptz not null, ends_at_utc timestamptz not null
      );
    `);
  });

  afterAll(async () => {
    client?.release();
    await pool?.end();
  });

  beforeEach(async () => {
    await client.query("truncate events, event_occurrences");
  });

  /** One event (its own series) with the given occurrences, local wall times in `tz`. */
  async function addEvent(
    tz: string,
    occurrences: Array<[string, string]>,
    opts: { status?: string; seriesId?: string } = {},
  ): Promise<string> {
    const id = randomUUID();
    const seriesId = opts.seriesId ?? id;
    await client.query(`insert into events values ($1, $2, $3, $4)`, [id, seriesId, opts.status ?? "published", tz]);
    for (const [start, end] of occurrences) {
      await client.query(
        `insert into event_occurrences (event_id, series_id, starts_at_utc, ends_at_utc)
         values ($1, $2, ($3::timestamp at time zone $5), ($4::timestamp at time zone $5))`,
        [id, seriesId, start, end, tz],
      );
    }
    return seriesId;
  }

  async function fieldsAt(nowUtc: string, seriesId: string): Promise<TimeFields | null> {
    const res = await client.query<TimeFields>(
      `with ${seriesTimeFieldsCtes("e.series_id = $2", "$1::timestamptz")}
       select series_id, upcoming_dates::text[] as upcoming_dates, event_date_buckets,
         earliest_upcoming_ts, earliest_upcoming_end_ts, last_upcoming_end_ts, listed_until_ts, upcoming_count
       from time_fields`,
      [nowUtc, seriesId],
    );
    return res.rows[0] ?? null;
  }

  const ms = (iso: string) => Date.parse(iso);
  const inDefault = (tf: TimeFields | null, nowUtc: string) =>
    !!tf && tf.upcoming_dates.length > 0 && !!tf.listed_until_ts && tf.listed_until_ts.getTime() > ms(nowUtc);
  const notEnded = (tf: TimeFields | null, nowUtc: string) =>
    !!tf && !!tf.last_upcoming_end_ts && tf.last_upcoming_end_ts.getTime() > ms(nowUtc);
  const inChip = (tf: TimeFields | null, nowUtc: string, chip: string) =>
    notEnded(tf, nowUtc) && tf!.event_date_buckets.includes(chip);
  const onDate = (tf: TimeFields | null, nowUtc: string, date: string) =>
    notEnded(tf, nowUtc) && tf!.upcoming_dates.includes(date);

  it("timed class 19:00–21:00 Berlin: listed at 20:30, gone at 21:01", async () => {
    const s = await addEvent("Europe/Berlin", [["2026-12-16 19:00", "2026-12-16 21:00"]]);
    const at2030 = "2026-12-16T19:30:00Z"; // 20:30 Berlin
    const at2101 = "2026-12-16T20:01:00Z"; // 21:01 Berlin
    const before = await fieldsAt(at2030, s);
    expect(inDefault(before, at2030)).toBe(true);
    expect(inChip(before, at2030, "today")).toBe(true);
    expect(await fieldsAt(at2101, s)).toBeNull();
    // Even a doc not yet refreshed drops at query time: its stored end is past.
    expect(inDefault(before, at2101)).toBe(false);
    expect(notEnded(before, at2101)).toBe(false);
  });

  it("Los Angeles Friday 19:30 class: listed under Friday and in 'today' while it is Friday there", async () => {
    const s = await addEvent("America/Los_Angeles", [["2026-12-18 19:30", "2026-12-18 21:30"]]);
    // Friday 18:00 in LA = Saturday 02:00 UTC.
    const now = "2026-12-19T02:00:00Z";
    const tf = await fieldsAt(now, s);
    expect(tf!.upcoming_dates).toEqual(["2026-12-18"]);
    expect(inChip(tf, now, "today")).toBe(true);
    expect(inChip(tf, now, "tomorrow")).toBe(false);
    expect(inDefault(tf, now)).toBe(true);
    // Friday is a weekday: not in this weekend.
    expect(inChip(tf, now, "this_weekend")).toBe(false);
  });

  it("Berlin event at 00:30 local is listed under its own date, not the day before", async () => {
    const s = await addEvent("Europe/Berlin", [["2026-12-19 00:30", "2026-12-19 03:00"]]);
    const now = "2026-12-17T12:00:00Z";
    const tf = await fieldsAt(now, s);
    expect(tf!.upcoming_dates).toEqual(["2026-12-19"]);
    expect(onDate(tf, now, "2026-12-18")).toBe(false);
    expect(onDate(tf, now, "2026-12-19")).toBe(true);
  });

  it("event that ended two hours ago is in no listing, chip or date", async () => {
    const s = await addEvent("Europe/Berlin", [["2026-12-16 10:00", "2026-12-16 12:00"]]);
    const now = "2026-12-16T13:00:00Z"; // 14:00 Berlin
    expect(await fieldsAt(now, s)).toBeNull();
  });

  it("Honolulu 17–20 Dec: listed on each of the four days, gone after the end of 20 Dec Hawaii time", async () => {
    const s = await addEvent("Pacific/Honolulu", [["2026-12-17 00:00", "2026-12-20 23:59"]]);
    const now = "2026-12-16T20:00:00Z";
    const tf = await fieldsAt(now, s);
    expect(tf!.upcoming_dates).toEqual(["2026-12-17", "2026-12-18", "2026-12-19", "2026-12-20"]);
    for (const d of tf!.upcoming_dates) expect(onDate(tf, now, d)).toBe(true);
    // 20 Dec 23:30 Hawaii (= 21 Dec 09:30 UTC): still today there.
    const late = "2026-12-21T09:30:00Z";
    expect(inChip(await fieldsAt(late, s), late, "today")).toBe(true);
    // 21 Dec 00:00 Hawaii: gone.
    expect(await fieldsAt("2026-12-21T10:00:00Z", s)).toBeNull();
  });

  it("retreat on day 2 of 5: not in the default listing; in 'today' and in a date filter for that day", async () => {
    const s = await addEvent("Europe/Lisbon", [["2026-12-15 16:00", "2026-12-19 13:00"]]);
    const now = "2026-12-16T11:00:00Z"; // day 2
    const tf = await fieldsAt(now, s);
    expect(inDefault(tf, now)).toBe(false);
    expect(inChip(tf, now, "today")).toBe(true);
    expect(onDate(tf, now, "2026-12-16")).toBe(true);
    // Past days stay in the date list.
    expect(tf!.upcoming_dates[0]).toBe("2026-12-15");
    // On day 1 it was in the default listing.
    const day1 = "2026-12-15T20:00:00Z";
    expect(inDefault(await fieldsAt(day1, s), day1)).toBe(true);
  });

  it("class that started 30 minutes ago and runs 2 hours: in the default listing, sorted first", async () => {
    const running = await addEvent("Europe/Berlin", [["2026-12-16 18:30", "2026-12-16 20:30"]]);
    const later = await addEvent("Europe/Berlin", [["2026-12-16 19:30", "2026-12-16 21:00"]]);
    const now = "2026-12-16T18:00:00Z"; // 19:00 Berlin
    const a = await fieldsAt(now, running);
    const b = await fieldsAt(now, later);
    expect(inDefault(a, now)).toBe(true);
    expect(a!.earliest_upcoming_ts!.getTime()).toBeLessThan(b!.earliest_upcoming_ts!.getTime());
  });

  it("date-only event over 3 days: default listing on day 1 only, chips on all 3 days, gone after day 3", async () => {
    const s = await addEvent("Europe/Rome", [["2026-12-18 00:00", "2026-12-20 23:59"]]);
    const days = [
      ["2026-12-18T10:00:00Z", true],
      ["2026-12-19T10:00:00Z", false],
      ["2026-12-20T10:00:00Z", false],
    ] as const;
    for (const [now, listed] of days) {
      const tf = await fieldsAt(now, s);
      expect(inDefault(tf, now)).toBe(listed);
      expect(inChip(tf, now, "today")).toBe(true);
    }
    expect(await fieldsAt("2026-12-20T23:00:00Z", s)).toBeNull(); // 21 Dec 00:00 Rome
  });

  it("20-day event is listed under its start date only", async () => {
    const s = await addEvent("Europe/Berlin", [["2027-01-04 10:00", "2027-01-23 17:00"]]);
    const now = "2026-12-16T12:00:00Z";
    const tf = await fieldsAt(now, s);
    expect(tf!.upcoming_dates).toEqual(["2027-01-04"]);
    // On day 3 it is in no chip and not in the default listing, but still not ended.
    const day3 = "2027-01-06T12:00:00Z";
    const mid = await fieldsAt(day3, s);
    expect(inChip(mid, day3, "today")).toBe(false);
    expect(inDefault(mid, day3)).toBe(false);
    expect(notEnded(mid, day3)).toBe(true);
  });

  it("14-day event still covers all its days", async () => {
    const s = await addEvent("Europe/Berlin", [["2027-01-04 10:00", "2027-01-17 17:00"]]);
    const tf = await fieldsAt("2026-12-16T12:00:00Z", s);
    expect(tf!.upcoming_dates).toHaveLength(14);
  });

  it("an end at exactly local midnight does not cover the next day; zero-length occurrence covers its day", async () => {
    const s = await addEvent("Europe/Berlin", [["2026-12-18 22:00", "2026-12-19 00:00"]]);
    expect((await fieldsAt("2026-12-16T12:00:00Z", s))!.upcoming_dates).toEqual(["2026-12-18"]);
    const z = await addEvent("Europe/Berlin", [["2026-12-18 20:00", "2026-12-18 20:00"]]);
    const tf = await fieldsAt("2026-12-16T12:00:00Z", z);
    expect(tf!.upcoming_dates).toEqual(["2026-12-18"]);
    // It drops out at its start (= its end).
    expect(await fieldsAt("2026-12-18T19:00:00Z", z)).toBeNull();
  });

  it("weekly series whose current session is running still shows through its next session", async () => {
    const s = await addEvent("Europe/Berlin", [
      ["2026-12-14 10:00", "2026-12-18 16:00"], // 5-day block in progress
      ["2026-12-21 10:00", "2026-12-25 16:00"],
    ]);
    const now = "2026-12-16T12:00:00Z";
    const tf = await fieldsAt(now, s);
    expect(inDefault(tf, now)).toBe(true);
    // Card and "soonest first" use the next session, not the running one.
    expect(tf!.earliest_upcoming_ts!.toISOString()).toBe("2026-12-21T09:00:00.000Z");
    expect(inChip(tf, now, "today")).toBe(true);
    expect(tf!.upcoming_count).toBe(2);
  });

  it("chips: weekend, weeks starting Monday, months, at the event's location", async () => {
    // Wednesday 16 Dec 2026 in Tokyo.
    const now = "2026-12-16T03:00:00Z";
    const sat = await addEvent("Asia/Tokyo", [["2026-12-19 10:00", "2026-12-19 12:00"]]);
    const nextMon = await addEvent("Asia/Tokyo", [["2026-12-21 10:00", "2026-12-21 12:00"]]);
    const jan = await addEvent("Asia/Tokyo", [["2027-01-09 10:00", "2027-01-09 12:00"]]);
    expect((await fieldsAt(now, sat))!.event_date_buckets).toEqual(["this_weekend", "this_week", "this_month"]);
    expect((await fieldsAt(now, nextMon))!.event_date_buckets).toEqual(["next_week", "this_month"]);
    expect((await fieldsAt(now, jan))!.event_date_buckets).toEqual(["next_month"]);
  });

  it("ignores cancelled siblings", async () => {
    const s = await addEvent("Europe/Berlin", [["2026-12-20 10:00", "2026-12-20 12:00"]], { status: "cancelled" });
    expect(await fieldsAt("2026-12-16T12:00:00Z", s)).toBeNull();
  });
});

describe.skipIf(!url)("host page upcoming / past split (Postgres)", () => {
  it("an in-progress event is upcoming; an ended one is past", async () => {
    const pool = new Pool({ connectionString: url, max: 1 });
    const client = await pool.connect();
    try {
      await client.query(`
        create temp table events (id text primary key, status text not null);
        create temp table event_occurrences (event_id text not null, starts_at_utc timestamptz not null, ends_at_utc timestamptz not null);
        insert into events values ('running', 'published'), ('ended', 'published');
        insert into event_occurrences values
          ('running', now() - interval '1 day', now() + interval '3 days'),
          ('ended',   now() - interval '3 hours', now() - interval '1 hour');
      `);
      const pick = async (where: string) =>
        (await client.query<{ id: string }>(
          `select e.id from events e join event_occurrences eo on eo.event_id = e.id where ${where} order by 1`,
        )).rows.map((r) => r.id);
      expect(await pick(HOST_PAGE_UPCOMING_OCCURRENCE_SQL)).toEqual(["running"]);
      expect(await pick(HOST_PAGE_PAST_EVENT_SQL)).toEqual(["ended"]);
    } finally {
      client.release();
      await pool.end();
    }
  });
});
