/**
 * Event slug lifecycle against real Postgres: the repo SQL, the slug-history
 * trigger and the uniqueness index, on session-local temp tables (temp tables
 * shadow the real ones, so no real data is read or written). Skipped unless
 * SLUG_SQL_TEST_DATABASE_URL points at a Postgres server with the schema, e.g.
 *
 *   SLUG_SQL_TEST_DATABASE_URL=postgres://user:pass@127.0.0.1:15432/db npx vitest run src/db/eventSlugLifecycle.test.ts
 */
import { randomUUID } from "node:crypto";

import type { CreateEventInput } from "@dr-events/shared";
import { Pool, type PoolClient } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createEvent, getEventSlugRedirect, setEventStatus, updateEvent } from "./eventRepo";
import { checkManualSlug, refreshAutoSlug, setManualSlug } from "./eventSlugRepo";

const url = process.env.SLUG_SQL_TEST_DATABASE_URL;

describe.skipIf(!url)("event slug lifecycle (Postgres)", () => {
  let pool: Pool;
  let client: PoolClient;
  let db: Pool;

  const CITY_LOCATION = randomUUID();
  const HOST = randomUUID();

  beforeAll(async () => {
    pool = new Pool({ connectionString: url, max: 1 });
    client = await pool.connect();
    db = client as unknown as Pool;
    await client.query(`
      create temp table events (like public.events including all);
      alter table events add column if not exists slug_is_manual boolean not null default false;
      create temp table event_slug_history (like public.event_slug_history including all);
      create trigger events_record_slug_change after update of slug on events
        for each row execute function public.record_event_slug_change();
      create temp table locations (id uuid primary key, city text);
      create temp table event_locations (event_id uuid not null, location_id uuid not null);
      create temp table organizers (id uuid primary key, name text not null);
      create temp table event_organizers (event_id uuid not null, organizer_id uuid not null, role_id uuid, display_order int not null default 0);
      create temp table event_users (user_id uuid not null, event_id uuid not null);
    `);
  });

  afterAll(async () => {
    client?.release();
    await pool?.end();
  });

  beforeEach(async () => {
    await client.query("truncate events, event_slug_history, locations, event_locations, organizers, event_organizers, event_users");
    await client.query("insert into locations values ($1, 'Fribourg - Freiburg')", [CITY_LOCATION]);
    await client.query("insert into organizers values ($1, 'Giorgi Risse')", [HOST]);
  });

  function input(overrides: Partial<CreateEventInput> = {}): CreateEventInput {
    return {
      title: "Danse consciente",
      descriptionJson: {},
      attendanceMode: "in_person",
      practiceCategoryId: randomUUID(),
      tags: [],
      languages: [],
      scheduleKind: "single",
      eventTimezone: "Europe/Zurich",
      singleStartAt: "2027-02-04T18:30:00.000Z",
      singleEndAt: "2027-02-04T20:30:00.000Z",
      visibility: "public",
      locationId: CITY_LOCATION,
      organizerRoles: [{ organizerId: HOST, roleId: randomUUID(), displayOrder: 0 }],
      ...overrides,
    } as CreateEventInput;
  }

  /** createEvent plus the venue/host links the POST route writes right after it. */
  async function create(overrides: Partial<CreateEventInput> = {}) {
    const event = await createEvent(db, null, input(overrides));
    await client.query("insert into event_locations values ($1, $2)", [event.id, CITY_LOCATION]);
    await client.query("insert into event_organizers (event_id, organizer_id) values ($1, $2)", [event.id, HOST]);
    return event;
  }

  /** The PATCH route's order: snapshot before, update, then the slug refresh. */
  async function save(id: string, patch: Record<string, unknown>) {
    const before = (await client.query("select status, published_at, slug_is_manual from events where id = $1", [id])).rows[0];
    await updateEvent(db, id, patch as never);
    await refreshAutoSlug(db, id, before);
    return slugOf(id);
  }

  async function slugOf(id: string): Promise<string> {
    return (await client.query("select slug from events where id = $1", [id])).rows[0].slug;
  }

  it("rename before first publish: the slug follows the title on every save, leaving no redirects", async () => {
    const event = await create();
    expect(event.slug).toBe("danse-consciente-fribourg-freiburg");

    expect(await save(event.id, { title: "Danse consciente 4 février 2027" })).toBe(
      "danse-consciente-4-fevrier-2027-fribourg-freiburg",
    );
    expect(await save(event.id, { title: "Cours de danse libre" })).toBe("cours-de-danse-libre-fribourg-freiburg");

    const history = await client.query("select * from event_slug_history");
    expect(history.rowCount).toBe(0);
    expect(await getEventSlugRedirect(db, "danse-consciente-fribourg-freiburg")).toBeNull();
  });

  it("the save that publishes still takes the new title; later renames keep the slug", async () => {
    const event = await create();
    expect(await save(event.id, { title: "Danse libre", status: "published" })).toBe("danse-libre-fribourg-freiburg");

    // Rename after publish: slug unchanged.
    expect(await save(event.id, { title: "Something else entirely" })).toBe("danse-libre-fribourg-freiburg");
  });

  it("rename after publish through the publish endpoint path: slug unchanged", async () => {
    const event = await create();
    await setEventStatus(db, event.id, "published");
    expect(await save(event.id, { title: "Renamed after publish" })).toBe(event.slug);

    // Unpublished again: it was published once, so still frozen.
    await setEventStatus(db, event.id, "draft");
    expect(await save(event.id, { title: "Renamed while draft again" })).toBe(event.slug);
  });

  it("manual slug edit on a published event redirects the old slug", async () => {
    const event = await create();
    await setEventStatus(db, event.id, "published");
    const before = (await client.query("select status, published_at, slug_is_manual from events where id = $1", [event.id])).rows[0];

    expect(await checkManualSlug(db, "cours-danse-4-fevrier", event.id)).toEqual({ ok: true });
    expect(await setManualSlug(db, event.id, "cours-danse-4-fevrier", before)).toEqual({ ok: true });

    expect(await slugOf(event.id)).toBe("cours-danse-4-fevrier");
    expect(await getEventSlugRedirect(db, event.slug)).toBe("cours-danse-4-fevrier");
  });

  it("manual slug on a draft: no redirect, and the title no longer drives it", async () => {
    const event = await create();
    const before = (await client.query("select status, published_at, slug_is_manual from events where id = $1", [event.id])).rows[0];
    expect(await setManualSlug(db, event.id, "my-own-link", before)).toEqual({ ok: true });
    expect((await client.query("select count(*)::int n from event_slug_history")).rows[0].n).toBe(0);

    expect(await save(event.id, { title: "A completely new title" })).toBe("my-own-link");
  });

  it("a slug in use by another event, or redirecting to one, is refused", async () => {
    const taken = await create({ title: "Taken" });
    const mine = await create({ title: "Mine" });

    expect(await checkManualSlug(db, taken.slug, mine.id)).toEqual({ ok: false, error: "taken" });

    // Another event's old (redirecting) slug is taken too.
    await setEventStatus(db, taken.id, "published");
    const before = (await client.query("select status, published_at, slug_is_manual from events where id = $1", [taken.id])).rows[0];
    await setManualSlug(db, taken.id, "taken-renamed", before);
    expect(await checkManualSlug(db, taken.slug, mine.id)).toEqual({ ok: false, error: "taken" });

    // Its own current slug is fine for itself; bad formats are refused.
    expect(await checkManualSlug(db, mine.slug, mine.id)).toEqual({ ok: true });
    expect(await checkManualSlug(db, "Bad Slug", mine.id)).toEqual({ ok: false, error: "invalid" });
    expect(await checkManualSlug(db, "new", mine.id)).toEqual({ ok: false, error: "reserved" });
  });

  it("auto slug clash: the start date comes first, numbers only after", async () => {
    const first = await create();
    const second = await create();
    const third = await create({ singleStartAt: "2027-02-04T10:00:00.000Z", singleEndAt: "2027-02-04T11:00:00.000Z" });
    expect(first.slug).toBe("danse-consciente-fribourg-freiburg");
    expect(second.slug).toBe("danse-consciente-fribourg-freiburg-2027-02-04");
    expect(third.slug).toBe("danse-consciente-fribourg-freiburg-2027-02-04-risse");
    const fourth = await create();
    expect(fourth.slug).toBe("danse-consciente-fribourg-freiburg-2027-02-04-risse-2");
  });

  it("duplicate then rename: the copy's slug comes from its own title, never from the source slug", async () => {
    const long = "freedomDANCE: danse libre, consciente et intuitive à Fribourg avec Giorgi, jeudi 21 janvier 2027";
    // The source carries a hand-set slug unrelated to its title.
    const source = await create({
      title: long,
      slug: "giorgi-thursday-class",
      singleStartAt: "2027-01-21T18:30:00.000Z",
      singleEndAt: "2027-01-21T20:30:00.000Z",
    });
    await setEventStatus(db, source.id, "published");
    expect(source.slug).toBe("giorgi-thursday-class");

    // The copy is created with the source's title (as the Duplicate form does):
    // its slug comes from that title, not from the source's slug.
    const copy = await create({ title: long, singleStartAt: "2027-02-04T18:30:00.000Z", singleEndAt: "2027-02-04T20:30:00.000Z" });
    expect(copy.slug).not.toContain("giorgi-thursday-class");
    expect(copy.slug).toBe("freedomdance-danse-libre-consciente-et-intuitive-a-fribourg-21-janvier-2027");

    // …and renamed to its own date before publishing: the slug follows.
    const renamed = long.replace("jeudi 21 janvier", "jeudi 4 février");
    expect(await save(copy.id, { title: renamed })).toBe(
      "freedomdance-danse-libre-consciente-et-intuitive-a-fribourg-4-fevrier-2027",
    );
    expect(await getEventSlugRedirect(db, copy.slug)).toBeNull();
  });

  it("a save with status published stamps published_at once", async () => {
    const event = await create();
    expect((await client.query("select published_at from events where id = $1", [event.id])).rows[0].published_at).toBeNull();

    await updateEvent(db, event.id, { status: "published" } as never);
    const first = (await client.query("select published_at from events where id = $1", [event.id])).rows[0].published_at;
    expect(first).toBeInstanceOf(Date);

    await updateEvent(db, event.id, { status: "draft" } as never);
    await updateEvent(db, event.id, { status: "published" } as never);
    const again = (await client.query("select published_at from events where id = $1", [event.id])).rows[0].published_at;
    expect(again.getTime()).toBe(first.getTime());
  });
});
