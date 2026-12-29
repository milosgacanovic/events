import {
  hostProseBioText,
  isEventIndexable,
  isHostIndexable,
  type CreateOrganizerInput,
  type UpdateOrganizerInput,
} from "@dr-events/shared";
import type { Pool, PoolClient } from "pg";

import { generateUniqueSlug } from "../utils/slug";
import { sanitizeDescriptionHtml } from "../utils/sanitizeHtml";

// Explicit column list matching OrganizerRow. Kept alongside the row type so
// downstream typed consumers stay in sync with SELECTed columns.
const ORGANIZER_SELECT_COLUMNS = `
  id, slug, name, external_source, external_id, description_json, description_html,
  website_url, external_url, tags, languages, city, country_code, image_url,
  avatar_path, status, entity_type, is_directory_source, detached_from_import, detached_at, detached_by_user_id,
  created_at, updated_at
`;

type OrganizerRow = {
  id: string;
  slug: string;
  name: string;
  external_source: string | null;
  external_id: string | null;
  description_json: Record<string, unknown>;
  description_html: string | null;
  website_url: string | null;
  external_url: string | null;
  tags: string[];
  languages: string[];
  city: string | null;
  country_code: string | null;
  image_url: string | null;
  avatar_path: string | null;
  status: "published" | "draft" | "archived";
  entity_type: "person" | "organization";
  is_directory_source: boolean;
  detached_from_import: boolean;
  detached_at: string | null;
  detached_by_user_id: string | null;
  created_at: string;
  updated_at: string;
};

type OrganizerLocationInput = {
  id?: string;
  externalSource?: string | null;
  externalId?: string | null;
  isPrimary?: boolean;
  label?: string | null;
  formattedAddress?: string | null;
  city?: string | null;
  countryCode?: string | null;
  lat?: number | null;
  lng?: number | null;
  provider?: string | null;
  placeId?: string | null;
};

export type OrganizerSearchInput = {
  q?: string;
  tags?: string[];
  languages?: string[];
  roleKeys?: string[];
  practiceCategoryIds?: string[];
  countryCode?: string;
  countryCodes?: string[];
  city?: string;
  showArchived?: boolean;
  page: number;
  pageSize: number;
};

function normalizeDescriptionHtml(input: CreateOrganizerInput | UpdateOrganizerInput): string | null | undefined {
  if (input.descriptionHtml !== undefined) {
    // All write paths pass through here, so sanitization here covers the
    // public /organizers routes, the admin /adminContent imports, and any
    // future route that calls createOrganizer/updateOrganizer.
    return sanitizeDescriptionHtml(input.descriptionHtml);
  }
  return undefined;
}

function normalizeLocations(
  input: CreateOrganizerInput | UpdateOrganizerInput,
): OrganizerLocationInput[] | undefined {
  if (input.locations) {
    return input.locations.map((location: OrganizerLocationInput) => ({
      ...location,
      countryCode: location.countryCode?.toLowerCase() ?? null,
      label: location.label?.trim() || null,
      formattedAddress: location.formattedAddress?.trim() || null,
      city: location.city?.trim() || null,
      provider: location.provider?.trim() || null,
      placeId: location.placeId?.trim() || null,
      externalSource: location.externalSource?.trim() || null,
      externalId: location.externalId?.trim() || null,
    }));
  }
  if (input.primaryLocation !== undefined) {
    if (input.primaryLocation === null) {
      return [];
    }
    return [{
      isPrimary: true,
      label: input.primaryLocation.label?.trim() || null,
      formattedAddress: input.primaryLocation.formattedAddress?.trim() || null,
      city: input.primaryLocation.city?.trim() || null,
      countryCode: input.primaryLocation.countryCode?.trim().toLowerCase() || null,
      lat: input.primaryLocation.lat ?? null,
      lng: input.primaryLocation.lng ?? null,
      provider: null,
      placeId: null,
      externalSource: null,
      externalId: null,
    }];
  }
  return undefined;
}

function buildOrganizerWhere(filters: Omit<OrganizerSearchInput, "page" | "pageSize">): {
  whereSql: string;
  values: unknown[];
} {
  const whereParts: string[] = [
    filters.showArchived
      ? "o.status in ('published', 'archived')"
      : "o.status = 'published'",
  ];
  const values: unknown[] = [];

  if (filters.q) {
    values.push(`%${filters.q}%`);
    const idx = values.length;
    whereParts.push(`(o.name ilike $${idx} or o.slug ilike $${idx})`);
  }

  if (filters.tags?.length) {
    values.push(filters.tags);
    whereParts.push(`o.tags && $${values.length}::text[]`);
  }

  if (filters.languages?.length) {
    values.push(filters.languages);
    whereParts.push(`o.languages && $${values.length}::text[]`);
  }

  if (filters.roleKeys?.length) {
    values.push(filters.roleKeys);
    whereParts.push(`
      exists (
        select 1
        from organizer_profile_roles opr
        join organizer_roles r on r.id = opr.role_id
        where opr.organizer_id = o.id
          and r.key = any($${values.length}::text[])
      )
    `);
  }

  if (filters.practiceCategoryIds?.length) {
    values.push(filters.practiceCategoryIds);
    whereParts.push(`
      exists (
        select 1
        from organizer_practices op
        where op.organizer_id = o.id
          and op.practice_id = any($${values.length}::uuid[])
      )
    `);
  }

  const normalizedCountryCodes = (
    filters.countryCodes?.length ? filters.countryCodes : filters.countryCode ? [filters.countryCode] : []
  )
    .map((value) => value.toLowerCase())
    .filter(Boolean);
  if (normalizedCountryCodes.length === 1) {
    values.push(normalizedCountryCodes[0]);
    whereParts.push(`lower(o.country_code) = $${values.length}`);
  } else if (normalizedCountryCodes.length > 1) {
    values.push(normalizedCountryCodes);
    whereParts.push(`lower(o.country_code) = any($${values.length}::text[])`);
  }

  const normalizedCities = (filters.city ?? "")
    .split(",")
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean);
  if (normalizedCities.length === 1) {
    values.push(normalizedCities[0]);
    whereParts.push(`(lower(o.city) = $${values.length} or exists (
      select 1 from organizer_locations ol
      where ol.organizer_id = o.id and lower(ol.city) = $${values.length}
    ))`);
  } else if (normalizedCities.length > 1) {
    values.push(normalizedCities);
    whereParts.push(`(lower(o.city) = any($${values.length}::text[]) or exists (
      select 1 from organizer_locations ol
      where ol.organizer_id = o.id and lower(ol.city) = any($${values.length}::text[])
    ))`);
  }

  return {
    whereSql: whereParts.join(" and "),
    values,
  };
}

type FacetsRow = {
  role_facets: Record<string, number> | null;
  language_facets: Record<string, number> | null;
  practice_facets: Record<string, number> | null;
  country_facets: Record<string, number> | null;
  city_facets: Record<string, number> | null;
  tag_facets: Record<string, number> | null;
};

// Disjunctive facet dimensions: each renders selectable options whose counts
// must reflect "what you'd get if you toggled this value" — i.e. computed with
// every OTHER active filter applied but NOT this dimension's own filter. The
// base (conjunctive) facets are wrong for an active dimension because selecting
// one value collapses that group to itself.
type DisjunctiveDim = "roleKey" | "practiceCategoryId" | "languages" | "countryCode";

function dimIsActive(input: OrganizerSearchInput, dim: DisjunctiveDim): boolean {
  switch (dim) {
    case "roleKey":
      return Boolean(input.roleKeys?.length);
    case "practiceCategoryId":
      return Boolean(input.practiceCategoryIds?.length);
    case "languages":
      return Boolean(input.languages?.length);
    case "countryCode":
      return Boolean(input.countryCodes?.length || input.countryCode);
  }
}

function inputWithoutDim(input: OrganizerSearchInput, dim: DisjunctiveDim): OrganizerSearchInput {
  switch (dim) {
    case "roleKey":
      return { ...input, roleKeys: [] };
    case "practiceCategoryId":
      return { ...input, practiceCategoryIds: [] };
    case "languages":
      return { ...input, languages: [] };
    case "countryCode":
      return { ...input, countryCodes: [], countryCode: undefined };
  }
}

async function runOrganizerFacets(pool: Pool, whereSql: string, values: unknown[]): Promise<FacetsRow> {
  const result = await pool.query<FacetsRow>(
    `
      with filtered as (
        select o.id, o.languages, o.tags, o.country_code, o.city
        from organizers o
        where ${whereSql}
      ),
      profile_role_data as (
        select opr.organizer_id, r.key as role_key
        from filtered f
        join organizer_profile_roles opr on opr.organizer_id = f.id
        join organizer_roles r on r.id = opr.role_id
      ),
      profile_practice_data as (
        select op.organizer_id, op.practice_id::text as practice_id
        from filtered f
        join organizer_practices op on op.organizer_id = f.id
      )
      select
        (select coalesce(json_object_agg(role_key, cnt), '{}') from (select role_key, count(distinct organizer_id) as cnt from profile_role_data group by role_key) x) as role_facets,
        (select coalesce(json_object_agg(language, cnt), '{}') from (select language, count(*) as cnt from filtered cross join unnest(languages) as language group by language) x) as language_facets,
        (select coalesce(json_object_agg(practice_id, cnt), '{}') from (select practice_id, count(distinct organizer_id) as cnt from profile_practice_data where practice_id is not null group by practice_id) x) as practice_facets,
        (select coalesce(json_object_agg(cc, cnt), '{}') from (select lower(country_code) as cc, count(*) as cnt from filtered where country_code is not null group by lower(country_code)) x) as country_facets,
        (select coalesce(json_object_agg(city, cnt), '{}') from (select lower(city) as city, count(*) as cnt from filtered where city is not null and city <> '' group by lower(city)) x) as city_facets,
        (select coalesce(json_object_agg(tag, cnt), '{}') from (select tag, count(*) as cnt from filtered cross join unnest(tags) as tag group by tag) x) as tag_facets
    `,
    values,
  );
  return result.rows[0] ?? ({} as FacetsRow);
}

export async function searchOrganizers(pool: Pool, input: OrganizerSearchInput) {
  const page = Math.max(input.page, 1);
  const pageSize = Math.min(Math.max(input.pageSize, 1), 50);
  const offset = (page - 1) * pageSize;

  const { whereSql, values } = buildOrganizerWhere(input);

  // Disjunctive facets are computed server-side in one round trip: base
  // (conjunctive) facets for non-active dimensions + one exclude-self facet
  // query per ACTIVE dimension. This replaces the client firing 4 separate
  // facet-warmer requests per filter change (1 HTTP call instead of 5).
  const disjunctiveDims = (["roleKey", "practiceCategoryId", "languages", "countryCode"] as const)
    .filter((dim) => dimIsActive(input, dim));

  const [rows, baseFacets, disjunctive] = await Promise.all([
    pool.query<OrganizerRow & { total_count: string; role_keys: string[]; practice_category_ids: string[] }>(
      `
        select
          o.*,
          page.total_count,
          coalesce(profile_role_meta.role_keys, '{}'::text[]) as role_keys,
          coalesce(profile_practice_meta.practice_category_ids, '{}'::text[]) as practice_category_ids
        from (
          select id, count(*) over() as total_count from organizers o
          where ${whereSql}
          order by o.name asc
          limit $${values.length + 1}
          offset $${values.length + 2}
        ) page
        join organizers o on o.id = page.id
        left join lateral (
          select array_agg(distinct r.key order by r.key) as role_keys
          from organizer_profile_roles opr
          join organizer_roles r on r.id = opr.role_id
          where opr.organizer_id = o.id
        ) profile_role_meta on true
        left join lateral (
          select array_agg(distinct op.practice_id::text order by op.practice_id::text) as practice_category_ids
          from organizer_practices op
          where op.organizer_id = o.id
        ) profile_practice_meta on true
        order by o.name asc
      `,
      [...values, pageSize, offset],
    ),
    runOrganizerFacets(pool, whereSql, values),
    Promise.all(
      disjunctiveDims.map((dim) => {
        const w = buildOrganizerWhere(inputWithoutDim(input, dim));
        return runOrganizerFacets(pool, w.whereSql, w.values).then((facets) => ({ dim, facets }));
      }),
    ),
  ]);

  const totalCount = Number(rows.rows[0]?.total_count ?? "0");

  // Seed every dimension from the base facets, then override each active
  // dimension with its exclude-self (disjunctive) counts.
  const facets = {
    roleKey: (baseFacets.role_facets ?? {}) as Record<string, number>,
    languages: (baseFacets.language_facets ?? {}) as Record<string, number>,
    practiceCategoryId: (baseFacets.practice_facets ?? {}) as Record<string, number>,
    tags: (baseFacets.tag_facets ?? {}) as Record<string, number>,
    countryCode: (baseFacets.country_facets ?? {}) as Record<string, number>,
    city: (baseFacets.city_facets ?? {}) as Record<string, number>,
  };

  for (const { dim, facets: f } of disjunctive) {
    if (dim === "roleKey") {
      facets.roleKey = (f.role_facets ?? {}) as Record<string, number>;
    } else if (dim === "practiceCategoryId") {
      facets.practiceCategoryId = (f.practice_facets ?? {}) as Record<string, number>;
    } else if (dim === "languages") {
      facets.languages = (f.language_facets ?? {}) as Record<string, number>;
    } else if (dim === "countryCode") {
      facets.countryCode = (f.country_facets ?? {}) as Record<string, number>;
    }
  }

  return {
    items: rows.rows,
    total: totalCount,
    facets,
    pagination: {
      page,
      pageSize,
      totalPages: Math.max(Math.ceil(totalCount / pageSize), 1),
    },
  };
}

type HostIndexabilityRow = {
  id: string;
  slug: string;
  status: string;
  updated_at: Date;
  description_html: string | null;
  description_json: unknown;
  has_upcoming: boolean;
  has_past_shown: boolean;
  is_directory_source: boolean;
};

/**
 * Every past event of a host, as a FROM ... WHERE fragment over `rel`
 * (event_organizers), `e` (events) and `known` (the event's date). The host
 * page's past list (listOrganizerPastOccurrences) and the thin-host rule both
 * read it, so the rule counts what the page shows.
 *
 * Dates come from the event itself, not from event_occurrences: the nightly
 * refresh deletes occurrences 30 days after they start (search needs no more),
 * while a host's history has no cutoff. Published + public only, so cancelled
 * events are not listed as if they had taken place.
 *
 * A recurring event appears once, at its latest past occurrence that still
 * exists, else at its stored start. Dates are never derived from the rrule.
 */
export const HOST_PAGE_PAST_EVENTS_FROM_SQL = `
  event_organizers rel
  join events e on e.id = rel.event_id
  left join lateral (
    select eo.starts_at_utc, eo.ends_at_utc
    from event_occurrences eo
    where e.schedule_kind = 'recurring' and eo.event_id = e.id and eo.ends_at_utc < now()
    order by eo.starts_at_utc desc
    limit 1
  ) latest on true
  cross join lateral (
    select
      coalesce(e.single_start_at, latest.starts_at_utc, e.rrule_dtstart_local) as starts_at_utc,
      coalesce(
        e.single_end_at,
        latest.ends_at_utc,
        e.rrule_dtstart_local + make_interval(mins => e.duration_minutes)
      ) as ends_at_utc
  ) known
  where e.status = 'published' and e.visibility = 'public' and known.ends_at_utc < now()
`;

/**
 * Which occurrences the host page lists as upcoming: not yet ended, so an
 * event in progress stays under upcoming until it ends, then moves to past.
 */
export const HOST_PAGE_UPCOMING_OCCURRENCE_SQL = `e.status in ('published', 'cancelled') and eo.ends_at_utc >= now()`;

/**
 * Inputs of isHostIndexable() for one host or every published host. Upcoming
 * counts published + public events; "past shown" is an event in the page's own
 * past list.
 */
async function listHostIndexabilityRows(pool: Pool, organizerId?: string): Promise<HostIndexabilityRow[]> {
  const res = await pool.query<HostIndexabilityRow>(
    `
      with up as (
        select distinct rel.organizer_id
        from event_organizers rel
        join events e on e.id = rel.event_id
        join event_occurrences oc on oc.event_id = e.id
        where e.status = 'published' and e.visibility = 'public'
          and oc.ends_at_utc >= now()
          and ($1::uuid is null or rel.organizer_id = $1::uuid)
      ),
      past as (
        select distinct rel.organizer_id
        from ${HOST_PAGE_PAST_EVENTS_FROM_SQL}
          and ($1::uuid is null or rel.organizer_id = $1::uuid)
      )
      select o.id, o.slug, o.status, o.updated_at, o.description_html, o.description_json, o.is_directory_source,
        (up.organizer_id is not null) as has_upcoming,
        (past.organizer_id is not null) as has_past_shown
      from organizers o
      left join up on up.organizer_id = o.id
      left join past on past.organizer_id = o.id
      where ($1::uuid is null and o.status = 'published') or o.id = $1::uuid
    `,
    [organizerId ?? null],
  );
  return res.rows;
}

function hostRowIsIndexable(row: HostIndexabilityRow): boolean {
  return isHostIndexable({
    status: row.status,
    hasUpcomingEvent: row.has_upcoming,
    hasPastEventShown: row.has_past_shown,
    bioLength: hostProseBioText(row.description_html, row.description_json).length,
    isDirectorySource: row.is_directory_source,
  });
}

/** Host detail: whether the page should be indexed (drives its robots meta). */
export async function isOrganizerIndexable(pool: Pool, organizerId: string): Promise<boolean> {
  const [row] = await listHostIndexabilityRows(pool, organizerId);
  return row ? hostRowIsIndexable(row) : false;
}

/** Hosts sitemap: every indexable host page (same predicate as the detail). */
export async function listIndexableHostsForSitemap(
  pool: Pool,
): Promise<Array<{ slug: string; lastmod: string }>> {
  const rows = await listHostIndexabilityRows(pool);
  return rows
    .filter((row) => hostRowIsIndexable(row))
    .map((row) => ({ slug: row.slug, lastmod: new Date(row.updated_at).toISOString() }))
    .sort((a, b) => a.slug.localeCompare(b.slug));
}

export async function getOrganizerBySlug(
  pool: Pool,
  slug: string,
  options?: {
    includeNonPublic?: boolean;
  },
) {
  const includeNonPublic = options?.includeNonPublic ?? false;
  const organizer = await pool.query<OrganizerRow>(
    `
      select * from organizers
      where slug = $1
        and (
          status = 'published'
          or ($2::boolean = true and status in ('draft', 'archived'))
        )
    `,
    [slug, includeNonPublic],
  );

  if (!organizer.rowCount) {
    return null;
  }

  const upcoming = await pool.query<{
    occurrence_id: string;
    starts_at_utc: string;
    ends_at_utc: string;
    status: string;
    event_id: string;
    event_slug: string;
    event_title: string;
    cover_image_url: string | null;
  }>(
    `
      select
        distinct
        eo.id as occurrence_id,
        eo.starts_at_utc,
        eo.ends_at_utc,
        eo.status,
        e.id as event_id,
        e.slug as event_slug,
        e.title as event_title,
        e.cover_image_path as cover_image_url
      from event_organizers rel
      join events e on e.id = rel.event_id
      join event_occurrences eo on eo.event_id = e.id
      where rel.organizer_id = $1
        and ${HOST_PAGE_UPCOMING_OCCURRENCE_SQL}
      order by eo.starts_at_utc asc
      limit 20
    `,
    [organizer.rows[0].id],
  );

  // Every indexable upcoming event page of this host (one row per event, at
  // its next occurrence), so the host page can server-render a link to each:
  // the card list only shows the first page. Same inputs and predicate as the
  // sitemap (listIndexableEventsForSitemap): sibling counts span the whole
  // series, so weekly sibling pages beyond the 60-day window (noindex) are
  // left out.
  const upcomingCandidates = await pool.query<{
    slug: string;
    title: string;
    status: string;
    visibility: string;
    event_timezone: string | null;
    date_only: boolean;
    next_start: Date | null;
    next_end: Date | null;
    sibling_count: number;
    series_next_start: Date | null;
    is_host_event: boolean;
  }>(
    `
      -- series_id is always set (createEvent defaults it to the event's own
      -- id), so join on it directly: that keeps idx_events_series_id usable.
      with series as (
        select distinct e.series_id as sid
        from event_organizers rel
        join events e on e.id = rel.event_id
        where rel.organizer_id = $1 and e.series_id is not null
      ),
      candidates as (
        select e.id, e.slug, e.title, e.status, e.visibility, e.event_timezone, e.date_only,
          e.series_id as sid,
          (select min(eo.starts_at_utc) from event_occurrences eo
            where eo.event_id = e.id and eo.ends_at_utc >= now()) as next_start,
          (select eo.ends_at_utc from event_occurrences eo
            where eo.event_id = e.id and eo.ends_at_utc >= now()
            order by eo.starts_at_utc limit 1) as next_end
        from series s
        join events e on e.series_id = s.sid
        where e.status = 'published' and e.visibility = 'public'
      )
      select c.slug, c.title, c.status, c.visibility, c.event_timezone, c.date_only, c.next_start, c.next_end,
        count(*) over (partition by c.sid)::int as sibling_count,
        min(c.next_start) over (partition by c.sid) as series_next_start,
        exists (select 1 from event_organizers rel where rel.event_id = c.id and rel.organizer_id = $1) as is_host_event
      from candidates c
    `,
    [organizer.rows[0].id],
  );
  const upcomingEvents = selectHostUpcomingEvents(upcomingCandidates.rows);

  const past = await listOrganizerPastOccurrences(pool, organizer.rows[0].id, 1, 20);

  const locations = await pool.query<{
    id: string;
    is_primary: boolean;
    external_source: string | null;
    external_id: string | null;
    label: string | null;
    formatted_address: string | null;
    country_code: string | null;
    city: string | null;
    lat: number | null;
    lng: number | null;
  }>(
    `
      select
        ol.id,
        ol.is_primary,
        ol.external_source,
        ol.external_id,
        ol.label,
        ol.formatted_address,
        ol.country_code,
        ol.city,
        st_y(ol.geom::geometry) as lat,
        st_x(ol.geom::geometry) as lng
      from organizer_locations ol
      where ol.organizer_id = $1
      order by ol.is_primary desc, ol.created_at desc
      limit 5
    `,
    [organizer.rows[0].id],
  );

  const practiceCategories = await pool.query<{ practice_category_id: string }>(
    `
      select op.practice_id::text as practice_category_id
      from organizer_practices op
      where op.organizer_id = $1
    `,
    [organizer.rows[0].id],
  );

  const roleKeys = await pool.query<{ role_key: string }>(
    `
      select r.key as role_key
      from organizer_profile_roles opr
      join organizer_roles r on r.id = opr.role_id
      where opr.organizer_id = $1
    `,
    [organizer.rows[0].id],
  );

  return {
    organizer: {
      ...organizer.rows[0],
      role_keys: roleKeys.rows.map((row) => row.role_key),
    },
    locations: locations.rows,
    upcomingOccurrences: upcoming.rows,
    pastOccurrences: past.rows.map((row) => ({
      occurrence_id: row.occurrence_id,
      starts_at_utc: row.starts_at_utc,
      ends_at_utc: row.ends_at_utc,
      status: "published",
      event_id: row.event_id,
      event_slug: row.event_slug,
      event_title: row.event_title,
      cover_image_url: row.cover_image_url,
    })),
    upcomingEvents,
    practiceCategoryIds: practiceCategories.rows.map((row) => row.practice_category_id),
  };
}

export type OrganizerEventOccurrenceRow = {
  /** The event's id: a past event's occurrence row may no longer exist. */
  occurrence_id: string;
  starts_at_utc: string;
  ends_at_utc: string;
  event_id: string;
  event_slug: string;
  event_title: string;
  cover_image_url: string | null;
  attendance_mode: string;
  date_only: boolean;
  event_timezone: string | null;
  languages: string[];
  tags: string[];
  practice_category_id: string | null;
  schedule_kind: string | null;
  sibling_count: number | null;
  city: string | null;
  country_code: string | null;
  total_count: string;
};

/**
 * The host page's past events: the full history, newest first. Events with the
 * same title and start are one row (re-imports of one class under a new
 * upstream id), always linking to the one created first. Display only.
 */
export async function listOrganizerPastOccurrences(
  pool: Pool,
  organizerId: string,
  page: number,
  pageSize: number,
): Promise<{ rows: OrganizerEventOccurrenceRow[]; totalCount: number }> {
  const safePage = Math.max(page, 1);
  const safeSize = Math.min(Math.max(pageSize, 1), 50);
  const offset = (safePage - 1) * safeSize;

  const result = await pool.query<OrganizerEventOccurrenceRow>(
    `
      with past as (
        select distinct on (e.title, known.starts_at_utc)
          e.id, e.title, known.starts_at_utc, known.ends_at_utc
        from ${HOST_PAGE_PAST_EVENTS_FROM_SQL}
          and rel.organizer_id = $1
        order by e.title, known.starts_at_utc, e.created_at, e.id
      ),
      page as (
        select past.*, count(*) over() as total_count
        from past
        order by starts_at_utc desc, title, id
        limit $2 offset $3
      )
      select
        e.id as occurrence_id,
        page.starts_at_utc,
        page.ends_at_utc,
        e.id as event_id,
        e.slug as event_slug,
        e.title as event_title,
        e.cover_image_path as cover_image_url,
        e.attendance_mode,
        e.event_timezone,
        e.date_only,
        e.languages,
        e.tags,
        e.practice_category_id::text as practice_category_id,
        e.schedule_kind,
        (
          select count(*)::int
          from events e2
          where e2.series_id = e.series_id
            and e2.status = 'published'
        ) as sibling_count,
        l.city,
        l.country_code,
        page.total_count
      from page
      join events e on e.id = page.id
      left join event_locations el on el.event_id = e.id
      left join locations l on l.id = el.location_id
      order by page.starts_at_utc desc, page.title, page.id
    `,
    [organizerId, safeSize, offset],
  );

  const totalCount = Number(result.rows[0]?.total_count ?? "0");
  return { rows: result.rows, totalCount };
}

export async function createOrganizer(pool: Pool, input: CreateOrganizerInput) {
  const slug = input.slug || await generateUniqueSlug(pool, "organizers", input.name);
  const imageUrl = input.imageUrl ?? input.avatarPath ?? null;
  const locationCity = input.primaryLocation?.city ?? input.city ?? null;
  const locationCountryCode = input.primaryLocation?.countryCode ?? input.countryCode ?? null;
  const normalizedLocations = normalizeLocations(input);
  const normalizedDescriptionHtml = normalizeDescriptionHtml(input);
  const client = await pool.connect();
  try {
    await client.query("begin");
    const result = await client.query<OrganizerRow>(
    `
      insert into organizers (
        slug,
        name,
        external_source,
        external_id,
        description_json,
        description_html,
        website_url,
        external_url,
        tags,
        languages,
        city,
        country_code,
        image_url,
        avatar_path,
        status,
        entity_type,
        is_directory_source
      )
      values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
      returning *
    `,
    [
      slug,
      input.name,
      input.externalSource ?? null,
      input.externalId ?? null,
      JSON.stringify(input.descriptionJson ?? {}),
      normalizedDescriptionHtml ?? null,
      input.websiteUrl ?? null,
      input.externalUrl ?? null,
      input.tags,
      input.languages,
      locationCity,
      locationCountryCode?.toLowerCase() ?? null,
      imageUrl,
      input.avatarPath ?? imageUrl,
      input.status,
      input.entityType ?? "person",
      input.isDirectorySource ?? false,
    ],
  );
    const created = result.rows[0];
    await syncOrganizerProfileRoles(client, created.id, input.profileRoleIds);
    await syncOrganizerPractices(client, created.id, input.practiceCategoryIds);
    await syncOrganizerLocations(client, created.id, normalizedLocations, input.primaryLocationId);
    await client.query("commit");
    return created;
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

function buildUpdateStatement(
  table: "organizers",
  id: string,
  fields: Record<string, unknown>,
): { sql: string; values: unknown[] } {
  const entries = Object.entries(fields).filter(([, value]) => value !== undefined);

  if (!entries.length) {
    return {
      sql: `select * from ${table} where id = $1`,
      values: [id],
    };
  }

  const values: unknown[] = [id];
  const setParts = entries.map(([key, value], index) => {
    values.push(value);
    return `${key} = $${index + 2}`;
  });

  return {
    sql: `update ${table} set ${setParts.join(", ")}, updated_at = now() where id = $1 returning *`,
    values,
  };
}

export async function updateOrganizer(pool: Pool, id: string, input: UpdateOrganizerInput) {
  const imageUrl = input.imageUrl ?? input.avatarPath;
  const locationCity = input.primaryLocation?.city ?? input.city;
  const locationCountryCode = input.primaryLocation?.countryCode ?? input.countryCode;
  const normalizedLocations = normalizeLocations(input);
  const normalizedDescriptionHtml = normalizeDescriptionHtml(input);
  const fields: Record<string, unknown> = {
    name: input.name,
    external_source: input.externalSource,
    external_id: input.externalId,
    description_json: input.descriptionJson ? JSON.stringify(input.descriptionJson) : undefined,
    description_html: normalizedDescriptionHtml,
    website_url: input.websiteUrl,
    external_url: input.externalUrl,
    tags: input.tags,
    languages: input.languages,
    city: locationCity,
    country_code: locationCountryCode?.toLowerCase(),
    image_url: imageUrl,
    avatar_path: input.avatarPath ?? imageUrl,
    status: input.status,
    entity_type: input.entityType,
    // Only an admin sends this (routes/organizers.ts); importer upserts never
    // do, so undefined leaves the stored flag alone.
    is_directory_source: input.isDirectorySource,
  };

  if (input.slug) {
    fields.slug = input.slug;
  }

  const client = await pool.connect();
  try {
    await client.query("begin");
    const { sql, values } = buildUpdateStatement("organizers", id, fields);
    const result = await client.query<OrganizerRow>(sql, values);
    const updated = result.rows[0] ?? null;
    if (!updated) {
      await client.query("rollback");
      return null;
    }
    await syncOrganizerProfileRoles(client, id, input.profileRoleIds);
    await syncOrganizerPractices(client, id, input.practiceCategoryIds);
    await syncOrganizerLocations(client, id, normalizedLocations, input.primaryLocationId);
    await client.query("commit");
    return updated;
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

async function syncOrganizerLocations(
  client: PoolClient,
  organizerId: string,
  locations: OrganizerLocationInput[] | undefined,
  primaryLocationId: string | null | undefined,
) {
  if (locations === undefined) {
    return;
  }
  if (locations.length === 0) {
    await client.query("delete from organizer_locations where organizer_id = $1", [organizerId]);
    return;
  }

  const filtered = locations.filter((location) => Boolean(
    location.label?.trim()
      || location.formattedAddress?.trim()
      || location.city?.trim()
      || location.countryCode?.trim()
      || (location.lat !== undefined && location.lat !== null)
      || (location.lng !== undefined && location.lng !== null),
  ));
  if (filtered.length === 0) {
    await client.query("delete from organizer_locations where organizer_id = $1", [organizerId]);
    return;
  }

  const explicitPrimaryId = primaryLocationId ?? null;
  let primaryResolved = false;

  await client.query("delete from organizer_locations where organizer_id = $1", [organizerId]);
  for (let index = 0; index < filtered.length; index += 1) {
    const location = filtered[index];
    const isPrimary = explicitPrimaryId
      ? location.id === explicitPrimaryId
      : (!primaryResolved && (location.isPrimary || index === 0));
    if (isPrimary) {
      primaryResolved = true;
    }
    await client.query(
      `
        insert into organizer_locations (
          organizer_id,
          external_source,
          external_id,
          is_primary,
          label,
          formatted_address,
          city,
          country_code,
          provider,
          place_id,
          verified_at,
          geom
        )
        values (
          $1,
          $2,
          $3,
          $4,
          $5,
          $6,
          $7,
          $8,
          $9,
          $10,
          case
            when $11::double precision is not null and $12::double precision is not null
              then now()
            else null
          end,
          case
            when $11::double precision is not null and $12::double precision is not null
              then st_setsrid(st_makepoint($12::double precision, $11::double precision), 4326)::geography
            else null
          end
        )
      `,
      [
        organizerId,
        location.externalSource ?? null,
        location.externalId ?? null,
        isPrimary,
        location.label?.trim() || null,
        location.formattedAddress?.trim() || null,
        location.city?.trim() || null,
        location.countryCode?.trim().toLowerCase() || null,
        location.provider?.trim() || null,
        location.placeId?.trim() || null,
        location.lat ?? null,
        location.lng ?? null,
      ],
    );
  }
}

async function syncOrganizerProfileRoles(
  client: PoolClient,
  organizerId: string,
  roleIds: string[] | undefined,
) {
  if (!roleIds) {
    return;
  }
  await client.query("delete from organizer_profile_roles where organizer_id = $1", [organizerId]);
  for (let index = 0; index < roleIds.length; index += 1) {
    await client.query(
      `
        insert into organizer_profile_roles (organizer_id, role_id, display_order)
        values ($1, $2, $3)
      `,
      [organizerId, roleIds[index], index],
    );
  }
}

async function syncOrganizerPractices(
  client: PoolClient,
  organizerId: string,
  practiceIds: string[] | undefined,
) {
  if (!practiceIds) {
    return;
  }
  await client.query("delete from organizer_practices where organizer_id = $1", [organizerId]);
  for (let index = 0; index < practiceIds.length; index += 1) {
    await client.query(
      `
        insert into organizer_practices (organizer_id, practice_id, display_order)
        values ($1, $2, $3)
      `,
      [organizerId, practiceIds[index], index],
    );
  }
}

export async function getOrganizerRelated(pool: Pool, id: string) {
  const [events, locations, roles, practices, alerts] = await Promise.all([
    pool.query<{ event_id: string; slug: string; title: string; status: string }>(
      `select eo.event_id, e.slug, e.title, e.status
       from event_organizers eo
       join events e on e.id = eo.event_id
       where eo.organizer_id = $1
       order by e.title`,
      [id],
    ),
    pool.query<{ id: string; label: string | null; city: string | null; country_code: string | null }>(
      `select id, label, city, country_code from organizer_locations where organizer_id = $1 order by is_primary desc, created_at`,
      [id],
    ),
    pool.query<{ key: string; label: string }>(
      `select r.key, r.label from organizer_profile_roles opr join organizer_roles r on r.id = opr.role_id where opr.organizer_id = $1`,
      [id],
    ),
    pool.query<{ practice_id: string }>(
      `select practice_id::text from organizer_practices where organizer_id = $1`,
      [id],
    ),
    pool.query<{ count: string }>(
      `select count(*)::text as count from user_alerts where organizer_id = $1`,
      [id],
    ),
  ]);

  return {
    events: events.rows.map((r) => ({ eventId: r.event_id, slug: r.slug, title: r.title, status: r.status })),
    locations: locations.rows,
    roles: roles.rows,
    practices: practices.rows.map((r) => r.practice_id),
    alertCount: Number(alerts.rows[0]?.count ?? 0),
  };
}

export async function deleteOrganizer(
  pool: Pool,
  id: string,
): Promise<{ found: boolean; affectedEventIds: string[] }> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    const affected = await client.query<{ event_id: string }>(
      `select event_id from event_organizers where organizer_id = $1`,
      [id],
    );
    const affectedEventIds = affected.rows.map((r) => r.event_id);
    const result = await client.query(
      `delete from organizers where id = $1 returning id`,
      [id],
    );
    await client.query("commit");
    return { found: (result.rowCount ?? 0) > 0, affectedEventIds };
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

export async function getOrganizerByExternalRef(
  pool: Pool,
  externalSource: string,
  externalId: string,
) {
  const result = await pool.query<OrganizerRow>(
    `
      select ${ORGANIZER_SELECT_COLUMNS}
      from organizers
      where external_source = $1
        and external_id = $2
      limit 1
    `,
    [externalSource, externalId],
  );
  return result.rows[0] ?? null;
}

/**
 * Minimal by-slug lookup for slug-collision reporting. Unlike
 * `getOrganizerBySlug` this skips the detail joins and ignores status, so a
 * draft or archived host that already owns the slug is still found.
 */
export async function getOrganizerIdentityBySlug(
  pool: Pool,
  slug: string,
): Promise<{ id: string; name: string; slug: string; status: string } | null> {
  const result = await pool.query<{ id: string; name: string; slug: string; status: string }>(
    `select id, name, slug, status from organizers where slug = $1 limit 1`,
    [slug],
  );
  return result.rows[0] ?? null;
}

export async function getOrganizerById(pool: Pool, id: string): Promise<OrganizerRow | null> {
  const result = await pool.query<OrganizerRow>(
    `select ${ORGANIZER_SELECT_COLUMNS} from organizers where id = $1 limit 1`,
    [id],
  );
  return result.rows[0] ?? null;
}

/**
 * Flip an organizer's detachment columns so subsequent importer runs skip it.
 * Mirrors `events.detached_from_import` flow (migration 020).
 */
export async function markOrganizerDetached(
  pool: Pool,
  id: string,
  detachedByUserId: string | null,
): Promise<void> {
  await pool.query(
    `update organizers
       set detached_from_import = true,
           detached_at = now(),
           detached_by_user_id = $2
     where id = $1`,
    [id, detachedByUserId],
  );
}

export async function reattachOrganizerToImport(pool: Pool, id: string): Promise<boolean> {
  const result = await pool.query(
    `update organizers
       set detached_from_import = false,
           detached_at = null,
           detached_by_user_id = null
     where id = $1 and detached_from_import = true
     returning id`,
    [id],
  );
  return (result.rowCount ?? 0) > 0;
}

export type HostUpcomingCandidate = {
  slug: string;
  title: string;
  status: string;
  visibility: string;
  event_timezone: string | null;
  date_only?: boolean;
  next_start: Date | null;
  next_end?: Date | null;
  sibling_count: number;
  series_next_start: Date | null;
  is_host_event: boolean;
};

/**
 * Every indexable upcoming event page of a host, soonest first (same
 * predicate as the sitemap). Deliberately uncapped: the host page must link
 * every one of them. A 500 cap left ~114 of the largest host's 614 unlinked.
 */
export function selectHostUpcomingEvents(rows: HostUpcomingCandidate[]) {
  return rows
    .filter((r) => r.is_host_event && r.next_start !== null && isEventIndexable({
      status: r.status,
      visibility: r.visibility,
      nextOccurrenceStartsAt: r.next_start,
      siblingCount: r.sibling_count,
      seriesNextOccurrenceStartsAt: r.series_next_start,
    }))
    .sort((x, y) => new Date(x.next_start!).getTime() - new Date(y.next_start!).getTime() || x.slug.localeCompare(y.slug))
    .map((r) => ({
      slug: r.slug,
      title: r.title,
      next_starts_at_utc: new Date(r.next_start!).toISOString(),
      next_ends_at_utc: r.next_end ? new Date(r.next_end).toISOString() : null,
      event_timezone: r.event_timezone,
      date_only: r.date_only === true,
    }));
}
