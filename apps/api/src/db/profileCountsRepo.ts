import type { Pool } from "pg";

export type ProfileCounts = { saves: number; rsvps: number; follows: number; comments: number };

/**
 * Profile tab counts. Saves and RSVPs count only events with an occurrence
 * that has not ended (an event in progress counts); occurrence status is
 * 'published' or 'cancelled'.
 */
export async function getProfileCounts(pool: Pick<Pool, "query">, keycloakSub: string): Promise<ProfileCounts> {
  const result = await pool.query<{
    save_count: number;
    rsvp_count: number;
    follow_count: number;
    comment_count: number;
  }>(
    `select
      (
        select count(*)::int
        from saved_events s
        where s.user_id = u.id
          and exists (
            select 1 from event_occurrences eo
            where eo.event_id = s.event_id
              and eo.ends_at_utc >= now()
              and eo.status = 'published'
          )
      ) as save_count,
      (
        select count(*)::int
        from event_rsvps r
        where r.user_id = u.id
          and exists (
            select 1 from event_occurrences eo
            where eo.ends_at_utc >= now()
              and eo.status = 'published'
              and (
                (r.occurrence_id is not null and eo.id = r.occurrence_id)
                or (r.occurrence_id is null and eo.event_id = r.event_id)
              )
          )
      ) as rsvp_count,
      (select count(*)::int from user_alerts where user_id = u.id and unsubscribed_at is null) as follow_count,
      (select count(*)::int from comments where user_id = u.id) as comment_count
     from users u where u.keycloak_sub = $1`,
    [keycloakSub],
  );
  const row = result.rows[0];
  return {
    saves: Number(row?.save_count ?? 0),
    rsvps: Number(row?.rsvp_count ?? 0),
    follows: Number(row?.follow_count ?? 0),
    comments: Number(row?.comment_count ?? 0),
  };
}
