import type { Pool, PoolClient } from "pg";

/**
 * Merging duplicate hosts and removing junk hosts (scripts/mergeHosts.ts).
 *
 * - "merge" hosts are duplicates of the target: their event links and
 *   follows move to the target, the host row is deleted, and its old URL
 *   301-redirects to the target (host_slug_redirects).
 * - "remove" hosts are not hosts at all (e.g. a country parsed as a teacher):
 *   their event links also move to the target, the row is deleted, and the
 *   old URL simply 404s — no redirect.
 *
 * The target host row itself is never modified. Event rows, URLs and slugs
 * are never modified; only event_organizers links change.
 */

export type HostMergeRequest = { into: string; merge: string[]; remove: string[] };

export type HostRef = { id: string; slug: string; name: string; status: string };

export type HostEventLink = {
  eventId: string;
  eventSlug: string;
  eventTitle: string;
  eventStatus: string;
  startsAt: string | null;
  roleId: string;
  displayOrder: number;
  /** Every host slug on the event right now, including this one. */
  eventHosts: string[];
  targetAlreadyLinked: boolean;
};

export type HostSideRows = {
  hostUsers: number;
  userAlerts: number;
  locations: number;
  practices: number;
  profileRoles: number;
  editorApplications: number;
  /** Older redirects that currently point at this host. */
  redirectsIn: string[];
};

export type HostMergeEntry = { kind: "merge" | "remove"; host: HostRef; links: HostEventLink[]; side: HostSideRows };

export type HostMergePlan = {
  target: HostRef | null;
  entries: HostMergeEntry[];
  affectedEventIds: string[];
  problems: string[];
};

type Queryable = Pool | PoolClient;

/** Request-level checks that need only the host rows. Pure. */
export function validateMergeRequest(req: HostMergeRequest, found: HostRef[]): string[] {
  const problems: string[] = [];
  const bySlug = new Map(found.map((h) => [h.slug, h]));
  const target = bySlug.get(req.into);
  if (!target) problems.push(`target host "${req.into}" not found`);
  else if (target.status !== "published") problems.push(`target host "${req.into}" is ${target.status}, not published`);
  const all = [...req.merge, ...req.remove];
  if (all.length === 0) problems.push("nothing to merge or remove");
  const seen = new Set<string>();
  for (const slug of all) {
    if (slug === req.into) problems.push(`"${slug}" is the target and cannot be merged or removed`);
    if (seen.has(slug)) problems.push(`"${slug}" is listed more than once`);
    seen.add(slug);
    if (!bySlug.has(slug)) problems.push(`host "${slug}" not found`);
  }
  return problems;
}

/** Problems found in the related rows of a source host. Pure. */
export function sideRowProblems(entry: Pick<HostMergeEntry, "host" | "side">): string[] {
  // Edit access is a person-level grant; never move or drop it silently.
  if (entry.side.hostUsers > 0) {
    return [`host "${entry.host.slug}" has ${entry.side.hostUsers} host_users access grant(s); resolve them by hand first`];
  }
  return [];
}

export async function planHostMerge(db: Queryable, req: HostMergeRequest): Promise<HostMergePlan> {
  const slugs = [req.into, ...req.merge, ...req.remove];
  const hostsResult = await db.query<HostRef>(
    `select id, slug, name, status from organizers where slug = any($1::text[])`,
    [slugs],
  );
  const found = hostsResult.rows;
  const problems = validateMergeRequest(req, found);
  const target = found.find((h) => h.slug === req.into) ?? null;
  const bySlug = new Map(found.map((h) => [h.slug, h]));

  // Dry runs may precede migration 067 on a fresh database.
  const redirectTable = await db.query<{ ok: boolean }>(`select to_regclass('host_slug_redirects') is not null as ok`);
  const hasRedirectTable = redirectTable.rows[0]?.ok === true;

  const entries: HostMergeEntry[] = [];
  const affected = new Set<string>();
  const sources = [
    ...req.merge.map((slug) => ({ slug, kind: "merge" as const })),
    ...req.remove.map((slug) => ({ slug, kind: "remove" as const })),
  ];
  for (const { slug, kind } of sources) {
    const host = bySlug.get(slug);
    if (!host || host.slug === req.into) continue;
    const linksResult = await db.query<HostEventLink>(
      `
        select e.id as "eventId", e.slug as "eventSlug", e.title as "eventTitle", e.status as "eventStatus",
               coalesce(
                 e.single_start_at,
                 (select min(oc.starts_at_utc) from event_occurrences oc where oc.event_id = e.id)
               )::text as "startsAt",
               eo.role_id as "roleId", eo.display_order as "displayOrder",
               array(
                 select o2.slug from event_organizers eo2 join organizers o2 on o2.id = eo2.organizer_id
                 where eo2.event_id = e.id order by eo2.display_order, o2.slug
               ) as "eventHosts",
               exists(
                 select 1 from event_organizers t
                 where t.event_id = e.id and t.organizer_id = $2 and t.role_id = eo.role_id
               ) as "targetAlreadyLinked"
        from event_organizers eo
        join events e on e.id = eo.event_id
        where eo.organizer_id = $1
        order by e.single_start_at nulls last, e.slug
      `,
      [host.id, target?.id ?? null],
    );
    const sideResult = await db.query<Omit<HostSideRows, "redirectsIn"> & { redirectsIn: string[] }>(
      `
        select
          (select count(*)::int from host_users where organizer_id = $1) as "hostUsers",
          (select count(*)::int from user_alerts where organizer_id = $1) as "userAlerts",
          (select count(*)::int from organizer_locations where organizer_id = $1) as "locations",
          (select count(*)::int from organizer_practices where organizer_id = $1) as "practices",
          (select count(*)::int from organizer_profile_roles where organizer_id = $1) as "profileRoles",
          (select count(*)::int from editor_applications where claim_host_id = $1) as "editorApplications",
          ${hasRedirectTable
            ? `array(select old_slug from host_slug_redirects where organizer_id = $1 order by old_slug)`
            : `array[]::text[]`} as "redirectsIn"
      `,
      [host.id],
    );
    const entry: HostMergeEntry = { kind, host, links: linksResult.rows, side: sideResult.rows[0] };
    problems.push(...sideRowProblems(entry));
    for (const link of entry.links) affected.add(link.eventId);
    entries.push(entry);
  }

  return { target, entries, affectedEventIds: [...affected], problems };
}

export type HostMergeResult = { plan: HostMergePlan; linksAdded: number; linksRemoved: number; alertsMoved: number; redirects: string[] };

/**
 * Applies the merge in one transaction. Re-plans inside the transaction (with
 * the host rows locked) so a stale dry run can't be applied blindly; throws if
 * the fresh plan has problems. Search/series refresh is the caller's job
 * (affectedEventIds in the result).
 */
export async function applyHostMerge(pool: Pool, req: HostMergeRequest, actorName: string): Promise<HostMergeResult> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query(`select id from organizers where slug = any($1::text[]) for update`, [
      [req.into, ...req.merge, ...req.remove],
    ]);
    const plan = await planHostMerge(client, req);
    if (plan.problems.length > 0 || !plan.target) {
      throw new Error(`merge blocked:\n- ${plan.problems.join("\n- ")}`);
    }
    const target = plan.target;
    const sourceIds = plan.entries.map((e) => e.host.id);
    const mergeEntries = plan.entries.filter((e) => e.kind === "merge");

    // 1. Event links → target (same role, keep the source's position). An
    //    event already linked to the target in that role keeps its link.
    const added = await client.query(
      `
        insert into event_organizers (event_id, organizer_id, role_id, display_order)
        select distinct on (event_id, role_id) event_id, $1::uuid, role_id, display_order
        from event_organizers
        where organizer_id = any($2::uuid[])
        order by event_id, role_id, display_order
        on conflict (event_id, organizer_id, role_id) do nothing
      `,
      [target.id, sourceIds],
    );
    const removed = await client.query(`delete from event_organizers where organizer_id = any($1::uuid[])`, [sourceIds]);

    // 2. Follows on a duplicate follow the real host (skip exact duplicates;
    //    those go with the cascade). Follows on a removed host are dropped.
    let alertsMoved = 0;
    for (const entry of mergeEntries) {
      const moved = await client.query(
        `
          update user_alerts a set organizer_id = $1
          where a.organizer_id = $2
            and not exists (
              select 1 from user_alerts b
              where b.user_id = a.user_id and b.organizer_id = $1
                and coalesce(b.city, '') = coalesce(a.city, '')
                and coalesce(b.country_code, '') = coalesce(a.country_code, '')
                and b.radius_km = a.radius_km
            )
        `,
        [target.id, entry.host.id],
      );
      alertsMoved += moved.rowCount ?? 0;
    }

    // 3. Redirects: each merged slug, and any older redirect that pointed at
    //    a merged host, now lands on the target.
    const redirects: string[] = [];
    for (const entry of mergeEntries) {
      await client.query(`update host_slug_redirects set organizer_id = $1 where organizer_id = $2`, [
        target.id,
        entry.host.id,
      ]);
      await client.query(
        `
          insert into host_slug_redirects (old_slug, organizer_id) values ($1, $2)
          on conflict (old_slug) do update set organizer_id = excluded.organizer_id, created_at = now()
        `,
        [entry.host.slug, target.id],
      );
      redirects.push(entry.host.slug, ...entry.side.redirectsIn);
    }

    // 4. Delete the source hosts (locations/practices/roles cascade; the
    //    target's own rows are untouched).
    await client.query(`delete from organizers where id = any($1::uuid[])`, [sourceIds]);

    // 5. Audit trail, one row per source host.
    for (const entry of plan.entries) {
      await client.query(
        `
          insert into activity_log (actor_id, actor_name, action, target_type, target_id, target_label, metadata, snapshot)
          values (null, $1, $2, 'host', $3, $4, $5, $6)
        `,
        [
          actorName,
          entry.kind === "merge" ? "host.merge" : "host.delete",
          entry.host.id,
          entry.host.name,
          JSON.stringify({
            slug: entry.host.slug,
            into: { id: target.id, slug: target.slug },
            redirect: entry.kind === "merge" ? `/hosts/${target.slug}` : null,
            events: entry.links.map((l) => ({ id: l.eventId, slug: l.eventSlug, roleId: l.roleId })),
            side: entry.side,
          }),
          JSON.stringify(entry.host),
        ],
      );
    }

    await client.query("commit");
    return { plan, linksAdded: added.rowCount ?? 0, linksRemoved: removed.rowCount ?? 0, alertsMoved, redirects };
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

/** Current slug of the host an old (merged) host slug redirects to. */
export async function getHostSlugRedirect(pool: Pool, oldSlug: string): Promise<string | null> {
  const result = await pool.query<{ slug: string }>(
    `
      select o.slug
      from host_slug_redirects r
      join organizers o on o.id = r.organizer_id
      where r.old_slug = $1
        and o.slug <> $1
        and o.status = 'published'
        and not exists (select 1 from organizers live where live.slug = $1)
      limit 1
    `,
    [oldSlug],
  );
  return result.rows[0]?.slug ?? null;
}
