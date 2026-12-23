import { DateTime } from "luxon";
import type { Pool } from "pg";

import {
  checkManualSlugFormat,
  generateEventSlug,
  type EventSlugContext,
  type ManualSlugProblem,
} from "../utils/eventSlug";
import { isSlugUniqueViolation } from "../utils/slug";

/**
 * Slug lifecycle of an event.
 *
 * - Until an event has been published for the first time and as long as
 *   nobody has set its slug by hand, the slug is rebuilt from the current
 *   title (plus city, start date, host surname) on every save.
 * - After the first publish the slug never changes on its own.
 * - The owner (creator or assigned manager) and admins can set the slug by
 *   hand at any time. A hand-set slug is never regenerated. When the event
 *   was ever published, the old slug keeps redirecting (event_slug_history,
 *   filled by the events_record_slug_change trigger).
 */

export type SlugStateRow = {
  status: string;
  published_at: Date | string | null;
  slug_is_manual?: boolean | null;
};

/** Published at least once: a publish timestamp, or a status only reachable through publishing. */
export function wasEverPublished(row: SlugStateRow): boolean {
  return row.published_at != null || row.status === "published" || row.status === "cancelled";
}

/** True when the slug still follows the title. */
export function slugFollowsTitle(row: SlugStateRow): boolean {
  return !wasEverPublished(row) && !row.slug_is_manual;
}

/** Local calendar date (YYYY-MM-DD) of an instant in the event's timezone. */
export function localStartDate(start: Date | string | null | undefined, timezone: string | null | undefined): string | null {
  if (!start) return null;
  const zone = timezone || "UTC";
  const dt = start instanceof Date ? DateTime.fromJSDate(start, { zone }) : DateTime.fromISO(start, { zone });
  return dt.isValid ? dt.toISODate() : null;
}

/**
 * Free for `eventId` (or for a new event when null): no other event uses it
 * as its slug, and no other event's old slug redirects from it. The event's
 * own old slugs are free for it to take back.
 */
export async function isEventSlugFreeFor(pool: Pool, candidate: string, eventId: string | null): Promise<boolean> {
  const result = await pool.query<{ taken: boolean }>(
    `
      select exists (select 1 from events where slug = $1 and ($2::uuid is null or id <> $2::uuid))
          or exists (select 1 from event_slug_history where old_slug = $1 and ($2::uuid is null or event_id <> $2::uuid))
        as taken
    `,
    [candidate, eventId],
  );
  return !result.rows[0]?.taken;
}

export type SlugContextInput = {
  title: string;
  attendanceMode?: string | null;
  city?: string | null;
  locationId?: string | null;
  organizerId?: string | null;
  startDate?: string | null;
};

/** Builds the slug context, looking up the city (by location) and host name (by organizer) when needed. */
export async function resolveSlugContext(pool: Pool, input: SlugContextInput): Promise<EventSlugContext> {
  const needCity = input.city === undefined && input.locationId;
  const result = await pool.query<{ city: string | null; organizer_name: string | null }>(
    `
      select
        (select l.city from locations l where l.id = $1::uuid) as city,
        (select o.name from organizers o where o.id = $2::uuid) as organizer_name
    `,
    [needCity ? input.locationId : null, input.organizerId ?? null],
  );
  const row = result.rows[0];
  const city = needCity ? row?.city ?? null : input.city ?? null;
  return {
    title: input.title,
    city: input.attendanceMode === "online" ? null : city,
    organizerName: row?.organizer_name ?? null,
    startDate: input.startDate ?? null,
  };
}

export async function computeAutoSlug(pool: Pool, input: SlugContextInput, eventId: string | null): Promise<string> {
  const ctx = await resolveSlugContext(pool, input);
  return generateEventSlug(ctx, (candidate) => isEventSlugFreeFor(pool, candidate, eventId));
}

type StoredSlugRow = SlugStateRow & {
  id: string;
  slug: string;
  title: string;
  attendance_mode: string;
  event_timezone: string;
  start_at: Date | null;
  city: string | null;
  organizer_id: string | null;
  created_by_user_id: string | null;
};

export async function getStoredSlugState(pool: Pool, eventId: string): Promise<StoredSlugRow | null> {
  const result = await pool.query<StoredSlugRow>(
    `
      select
        e.id, e.slug, e.title, e.status, e.published_at, e.slug_is_manual,
        e.attendance_mode, e.event_timezone, e.created_by_user_id,
        coalesce(e.single_start_at, e.rrule_dtstart_local) as start_at,
        (select l.city from event_locations el join locations l on l.id = el.location_id
          where el.event_id = e.id limit 1) as city,
        (select eo.organizer_id from event_organizers eo
          where eo.event_id = e.id order by eo.display_order, eo.organizer_id limit 1) as organizer_id
      from events e
      where e.id = $1
    `,
    [eventId],
  );
  return result.rows[0] ?? null;
}

/**
 * After a save: rebuilds the slug from the stored title, venue, host and
 * start date when the slug still follows the title. `before` is the event as
 * it was before this save, so the save that publishes an event still takes
 * the title it was published with. Returns the slug now in place.
 *
 * Slugs of a never-published event were never public, so they leave no
 * redirect behind (and do not block those URLs for other events).
 */
export async function refreshAutoSlug(pool: Pool, eventId: string, before: SlugStateRow): Promise<string | null> {
  if (!slugFollowsTitle(before)) return null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const state = await getStoredSlugState(pool, eventId);
    if (!state || state.slug_is_manual) return state?.slug ?? null;
    const next = await computeAutoSlug(
      pool,
      {
        title: state.title,
        attendanceMode: state.attendance_mode,
        city: state.city,
        organizerId: state.organizer_id,
        startDate: localStartDate(state.start_at, state.event_timezone),
      },
      eventId,
    );
    if (next === state.slug) return state.slug;
    try {
      await pool.query("update events set slug = $2 where id = $1 and slug_is_manual = false", [eventId, next]);
      await pool.query("delete from event_slug_history where event_id = $1", [eventId]);
      return next;
    } catch (error) {
      // Another save took the same slug between the check and the update: try again.
      if (!isSlugUniqueViolation(error, "events")) throw error;
    }
  }
  return null;
}

export type ManualSlugCheck = { ok: true } | { ok: false; error: ManualSlugProblem | "taken" };

export async function checkManualSlug(pool: Pool, slug: string, eventId: string | null): Promise<ManualSlugCheck> {
  const problem = checkManualSlugFormat(slug);
  if (problem) return { ok: false, error: problem };
  if (!(await isEventSlugFreeFor(pool, slug, eventId))) return { ok: false, error: "taken" };
  return { ok: true };
}

/**
 * Sets a hand-typed slug (already checked with checkManualSlug). It is never
 * regenerated afterwards. A redirect from the old slug is kept only when the
 * event was ever published.
 */
export async function setManualSlug(
  pool: Pool,
  eventId: string,
  slug: string,
  before: SlugStateRow,
): Promise<ManualSlugCheck> {
  try {
    await pool.query("update events set slug = $2, slug_is_manual = true where id = $1", [eventId, slug]);
  } catch (error) {
    if (isSlugUniqueViolation(error, "events")) return { ok: false, error: "taken" };
    throw error;
  }
  if (!wasEverPublished(before)) {
    await pool.query("delete from event_slug_history where event_id = $1", [eventId]);
  }
  return { ok: true };
}

/** Owner of the event (creator or assigned manager); admins are checked by the caller. */
export async function isEventOwner(pool: Pool, userId: string, eventId: string): Promise<boolean> {
  const result = await pool.query<{ ok: boolean }>(
    `
      select exists(
        select 1 from events where id = $2 and created_by_user_id = $1
        union all
        select 1 from event_users where user_id = $1 and event_id = $2
      ) as ok
    `,
    [userId, eventId],
  );
  return result.rows[0]?.ok ?? false;
}
