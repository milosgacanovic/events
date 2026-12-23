import {
  createEventSchema,
  plainText,
  updateEventSchema,
  type CreateEventInput,
  type UpdateEventInput,
} from "@dr-events/shared";
import type { FastifyPluginAsync } from "fastify";
import { DateTime } from "luxon";
import { z } from "zod";

import {
  createEvent,
  getEventById,
  getEventByExternalRef,
  getEventBySlug,
  getEventSlugRedirect,
  searchEventsFallback,
  setEventOrganizers,
  updateEvent,
  listIndexableEventsForSitemap,
} from "../db/eventRepo";
import { createLocation, getEventDefaultLocation, setEventDefaultLocation, updateLocation } from "../db/locationRepo";
import { findOrCreateUserBySub, isServiceAccount } from "../db/userRepo";
import { resolveUserId, requireEventAccess } from "../middleware/ownership";
import { canUserEditEvent } from "../db/manageRepo";
import { archiveEvent, cancelEvent, publishEvent, regenerateOccurrences, syncSeriesAfterHardDelete, syncSeriesForEvent, unpublishEvent } from "../services/eventLifecycleService";
import { SERIES_INDEX, type SeriesDoc } from "../services/meiliService";
import { deriveSeriesCadence } from "../services/seriesCadenceService";
import { recordActivity } from "../services/activityLogger";
import { isImportedSource } from "../utils/eventDuplicate";
import { logValidation } from "../utils/validationError";
import { enforceWriteRateLimit } from "../utils/enforceWriteRateLimit";
import { getCityPagePath } from "../db/cityRepo";
import { getCurrentHubSlug } from "../db/seriesHubRepo";
import { WRITE_RATE_LIMIT_BULK_MAX } from "../middleware/rateLimit";
import { recordPublish, recordSearchDuration } from "../services/metricsStore";
import { clearSearchCache, getSearchCache, setSearchCache } from "../services/searchCache";
import {
  EVENT_DATE_PRESETS,
  parseEventDatePresets,
  resolveSafeTimeZone,
} from "../utils/eventDatePresets";
import { withDateOnly } from "../utils/eventResponse";
import {
  checkManualSlug,
  computeAutoSlug,
  getStoredSlugState,
  isEventOwner,
  localStartDate,
  refreshAutoSlug,
  setManualSlug,
  slugFollowsTitle,
  wasEverPublished,
  type ManualSlugCheck,
} from "../db/eventSlugRepo";
import { isSlugUniqueViolation } from "../utils/slug";
import { buildSeriesMeiliFilters, isDefaultListing } from "../utils/seriesFilters";

const searchQuerySchema = z.object({
  q: z.string().optional(),
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
  includePast: z.enum(["true", "false"]).optional(),
  includeInProgress: z.enum(["true", "false"]).optional(),
  practiceCategoryId: z.string().optional(),
  practice: z.string().optional(),
  practiceSubcategoryId: z.string().uuid().optional(),
  eventFormatId: z.string().optional(),
  format: z.string().optional(),
  tags: z.string().optional(),
  languages: z.string().optional(),
  attendanceMode: z.string().optional(),
  organizerId: z.string().uuid().optional(),
  countryCode: z.string().optional(),
  city: z.string().optional(),
  hasGeo: z.enum(["true", "false"]).optional(),
  geoLat: z.coerce.number().min(-90).max(90).optional(),
  geoLng: z.coerce.number().min(-180).max(180).optional(),
  geoRadius: z.coerce.number().positive().optional(),
  eventDate: z.string().optional(),
  tz: z.string().optional(),
  skipEventDateFacet: z.enum(["true", "false"]).optional(),
  disjunctiveFacets: z.string().optional(),
  showUnlisted: z.enum(["true", "false"]).optional(),
  page: z.coerce.number().int().positive().default(1),
  pageSize: z.coerce.number().int().positive().max(50).default(20),
  sort: z.enum(["date_asc", "date_desc", "startsAtAsc", "startsAtDesc", "publishedAtDesc", "relevance"]).default("date_asc"),
});

function isExternalRefConflict(error: unknown): boolean {
  const value = error as { code?: string; constraint?: string; message?: string } | undefined;
  if (!value || value.code !== "23505") {
    return false;
  }

  if (value.constraint === "events_external_source_external_id_unique_idx") {
    return true;
  }

  return Boolean(value.message?.includes("events_external_source_external_id_unique_idx"));
}

function csvToList(value?: string): string[] {
  if (!value) return [];
  return value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

type DisjunctiveGroup = "practice" | "eventFormat" | "languages" | "attendance" | "country";

const DISJUNCTIVE_GROUP_META: Record<DisjunctiveGroup, { meiliAttribute: string; responseKey: string }> = {
  practice: { meiliAttribute: "practice_category_id", responseKey: "practiceCategoryId" },
  eventFormat: { meiliAttribute: "event_format_id", responseKey: "eventFormatId" },
  languages: { meiliAttribute: "languages", responseKey: "languages" },
  attendance: { meiliAttribute: "attendance_mode", responseKey: "attendanceMode" },
  country: { meiliAttribute: "country_code", responseKey: "countryCode" },
};

function disjunctiveOverride(
  group: DisjunctiveGroup,
): Partial<Parameters<typeof buildSeriesMeiliFilters>[0]> {
  switch (group) {
    case "practice":
      return { practiceCategoryIds: [] };
    case "eventFormat":
      return { eventFormatIds: [] };
    case "languages":
      return { languages: [] };
    case "attendance":
      return { attendanceModes: [] };
    case "country":
      return { countryCodes: [] };
  }
}

async function resolveTaxonomyIdsFromKeys(
  db: Parameters<typeof getEventById>[0],
  input: { practiceKeys: string[]; formatKeys: string[] },
): Promise<{ practiceCategoryIds: string[]; eventFormatIds: string[] }> {
  const [practiceRows, eventFormatRows] = await Promise.all([
    input.practiceKeys.length
      ? db.query<{ id: string }>(
        `
          select id
          from practices
          where key = any($1::text[])
            and is_active = true
        `,
        [input.practiceKeys],
      )
      : Promise.resolve({ rows: [] } as { rows: Array<{ id: string }> }),
    input.formatKeys.length
      ? db.query<{ id: string }>(
        `
          select id
          from event_formats
          where key = any($1::text[])
            and is_active = true
        `,
        [input.formatKeys],
      )
      : Promise.resolve({ rows: [] } as { rows: Array<{ id: string }> }),
  ]);

  return {
    practiceCategoryIds: practiceRows.rows.map((row) => row.id),
    eventFormatIds: eventFormatRows.rows.map((row) => row.id),
  };
}

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function parseUuidCsv(value?: string): string[] | null {
  const items = csvToList(value);
  for (const item of items) {
    if (!uuidPattern.test(item)) {
      return null;
    }
  }
  return items;
}

function resolveCoverImagePath(input: { coverImagePath?: string | null; coverImageUrl?: string | null }) {
  if (input.coverImageUrl !== undefined) {
    return input.coverImageUrl;
  }

  return input.coverImagePath;
}


function hasScheduleShapeChanges(
  previous: {
    schedule_kind: string;
    single_start_at: string | null;
    single_end_at: string | null;
    rrule: string | null;
    rrule_dtstart_local: string | null;
    duration_minutes: number | null;
    event_timezone: string;
  },
  next: {
    schedule_kind: string;
    single_start_at: string | null;
    single_end_at: string | null;
    rrule: string | null;
    rrule_dtstart_local: string | null;
    duration_minutes: number | null;
    event_timezone: string;
  },
): boolean {
  return (
    previous.schedule_kind !== next.schedule_kind ||
    previous.single_start_at !== next.single_start_at ||
    previous.single_end_at !== next.single_end_at ||
    previous.rrule !== next.rrule ||
    previous.rrule_dtstart_local !== next.rrule_dtstart_local ||
    previous.duration_minutes !== next.duration_minutes ||
    previous.event_timezone !== next.event_timezone
  );
}

// Hand-set slug problems: 400 for the format, 409 when another event has it.
function manualSlugError(check: Exclude<ManualSlugCheck, { ok: true }>): { status: number; body: { error: string } } {
  if (check.error === "taken") return { status: 409, body: { error: "slug_taken" } };
  return { status: 400, body: { error: check.error === "reserved" ? "slug_reserved" : "slug_invalid" } };
}

const slugPreviewSchema = z.object({
  eventId: z.string().uuid().optional(),
  title: z.string().max(250).optional(),
  attendanceMode: z.string().optional(),
  locationId: z.string().uuid().nullable().optional(),
  locationLat: z.number().nullable().optional(),
  locationLng: z.number().nullable().optional(),
  locationCity: z.string().max(250).nullable().optional(),
  organizerIds: z.array(z.string().uuid()).max(50).optional(),
  scheduleKind: z.enum(["single", "recurring"]).optional(),
  singleStartAt: z.string().nullable().optional(),
  rruleDtstartLocal: z.string().nullable().optional(),
  eventTimezone: z.string().max(100).optional(),
  slug: z.string().trim().max(200).optional(),
});

const eventRoutes: FastifyPluginAsync = async (app) => {
  app.get("/events/search", async (request, reply) => {
    const startedAt = Date.now();
    const parsed = searchQuerySchema.safeParse(request.query);
    if (!parsed.success) {
      reply.code(400);
      return logValidation(request, parsed.error);
    }

    const now = DateTime.utc();
    const includePast = parsed.data.includePast === "true";
    const includeInProgress = parsed.data.includeInProgress === "true";
    const from = parsed.data.from ?? (includePast ? "1970-01-01T00:00:00.000Z" : now.toISO());
    const to = parsed.data.to ?? now.plus({ days: 365 }).toISO();
    const eventDatePresets = parseEventDatePresets(parsed.data.eventDate);
    const timezone = resolveSafeTimeZone(parsed.data.tz);
    const tags = csvToList(parsed.data.tags).map((t) => t.toLowerCase());
    const languages = csvToList(parsed.data.languages);
    const rawAttendanceModes = csvToList(parsed.data.attendanceMode);
    const attendanceModes = rawAttendanceModes.filter(
      (value): value is "in_person" | "online" | "hybrid" =>
        value === "in_person" || value === "online" || value === "hybrid",
    );
    if (rawAttendanceModes.length > 0 && attendanceModes.length !== rawAttendanceModes.length) {
      reply.code(400);
      return { error: "invalid_attendance_mode" };
    }
    const practiceCategoryUuids = parseUuidCsv(parsed.data.practiceCategoryId);
    const eventFormatUuids = parseUuidCsv(parsed.data.eventFormatId);
    const practiceKeys = csvToList(parsed.data.practice);
    const formatKeys = csvToList(parsed.data.format);
    const resolvedFromKeys = await resolveTaxonomyIdsFromKeys(app.db, {
      practiceKeys,
      formatKeys,
    });
    const practiceCategoryIds = [
      ...(practiceCategoryUuids ?? []),
      ...resolvedFromKeys.practiceCategoryIds,
    ];
    const eventFormatIds = [
      ...(eventFormatUuids ?? []),
      ...resolvedFromKeys.eventFormatIds,
    ];
    if (!practiceCategoryUuids || !eventFormatUuids) {
      reply.code(400);
      return {
        error: "invalid_uuid_list",
      };
    }
    const countryCodes = csvToList(parsed.data.countryCode).map((value) => value.toLowerCase());
    const cityFilters = csvToList(parsed.data.city);
    const hasGeo = parsed.data.hasGeo ? parsed.data.hasGeo === "true" : undefined;

    if (request.headers.authorization) {
      try {
        await app.authenticate(request);
      } catch {
        // Ignore auth failures — showUnlisted simply won't be respected.
      }
    }
    const isEditor = Boolean(request.auth?.isEditor);
    const showUnlisted = isEditor && parsed.data.showUnlisted === "true";

    // Anonymous requests get CDN-friendly caching; authenticated ones (admins
    // with showUnlisted) must never share a cache entry with anon users.
    // s-maxage lets a front edge (Cloudflare) cache for 60s while allowing
    // stale-while-revalidate to mask origin blips. Vary on Authorization so
    // any auth scheme segments the cache correctly.
    if (request.auth) {
      reply.header("Cache-Control", "private, max-age=0, must-revalidate");
    } else {
      reply.header("Cache-Control", "public, max-age=30, s-maxage=60, stale-while-revalidate=120");
      // Cache-Tag is a Cloudflare Enterprise purge hook; harmless on lower
      // plans. Lets us fire a single tag-purge on any event-write lifecycle.
      reply.header("Cache-Tag", "events-search,series-index");
    }
    reply.header("Vary", "Authorization");

    const normalizedSort =
      parsed.data.sort === "date_desc" ? "startsAtDesc"
        : parsed.data.sort === "date_asc" ? "startsAtAsc"
          : parsed.data.sort;

    // Canonicalize array filter values so equivalent requests (e.g.
    // tags=b,a vs tags=a,b) collapse to the same cache slot.
    const sortedStrings = (arr: string[]) => [...arr].sort();
    const cacheKeyPayload = {
      q: parsed.data.q ?? "",
      from: from ?? "",
      to: to ?? "",
      practiceCategoryId: sortedStrings(practiceCategoryIds).join(",") || null,
      practiceSubcategoryId: parsed.data.practiceSubcategoryId ?? null,
      eventFormatId: sortedStrings(eventFormatIds).join(",") || null,
      tags: sortedStrings(tags),
      languages: sortedStrings(languages),
      attendanceMode: sortedStrings(attendanceModes).join(",") || null,
      organizerId: parsed.data.organizerId ?? null,
      countryCode: sortedStrings(countryCodes).join(",") || null,
      city: sortedStrings(cityFilters).join(",") || null,
      hasGeo: hasGeo ?? null,
      geoLat: parsed.data.geoLat ?? null,
      geoLng: parsed.data.geoLng ?? null,
      geoRadius: parsed.data.geoRadius ?? null,
      eventDate: sortedStrings(eventDatePresets),
      includeInProgress,
      tz: timezone,
      skipEventDateFacet: parsed.data.skipEventDateFacet === "true",
      showUnlisted,
      sort: normalizedSort,
      page: parsed.data.page,
      pageSize: parsed.data.pageSize,
    };
    const cached = getSearchCache<Record<string, unknown>>("events_search", cacheKeyPayload);
    if (cached) {
      request.log.info({ msg: "search_cache_hit", scope: "events_search" });
      return cached;
    }
    request.log.info({ msg: "search_cache_miss", scope: "events_search" });

    try {
      const fromUtc = from ?? now.toISO()!;
      const toUtc = to ?? now.plus({ days: 365 }).toISO()!;
      const seriesFilters = buildSeriesMeiliFilters({
        fromUtc,
        toUtc,
        practiceCategoryIds,
        practiceSubcategoryId: parsed.data.practiceSubcategoryId,
        eventFormatIds,
        tags,
        languages,
        attendanceModes,
        organizerId: parsed.data.organizerId,
        countryCodes,
        cities: cityFilters,
        hasGeo,
        geoLat: parsed.data.geoLat,
        geoLng: parsed.data.geoLng,
        geoRadius: parsed.data.geoRadius,
        selectedEventDatePresets: eventDatePresets,
        includeInProgress,
        nowMs: now.toMillis(),
      });
      if (!showUnlisted) {
        seriesFilters.push(`visibility = "public"`);
      }
      const sortExpression: string | null =
        normalizedSort === "relevance"
          ? null
          : normalizedSort === "startsAtDesc"
            ? "earliest_upcoming_ts:desc"
            : normalizedSort === "publishedAtDesc"
              ? "latest_created_ts:desc"
              : "earliest_upcoming_ts:asc";

      // Multi-search bundles main query + disjunctive-facet variants +
      // date-preset bucket counts into a single Meili request. See the
      // 10x-scale design doc: one HTTP roundtrip, one Meili queue entry.
      const disjunctiveGroups = csvToList(parsed.data.disjunctiveFacets)
        .filter((g): g is DisjunctiveGroup =>
          g === "practice" || g === "eventFormat" || g === "languages" || g === "attendance" || g === "country",
        );

      const baseFilterInput = {
        fromUtc,
        toUtc,
        practiceCategoryIds,
        practiceSubcategoryId: parsed.data.practiceSubcategoryId,
        eventFormatIds,
        tags,
        languages,
        attendanceModes,
        organizerId: parsed.data.organizerId,
        countryCodes,
        cities: cityFilters,
        hasGeo,
        geoLat: parsed.data.geoLat,
        geoLng: parsed.data.geoLng,
        geoRadius: parsed.data.geoRadius,
        includeInProgress,
        nowMs: now.toMillis(),
      };

      const mainFacets = [
        "practice_category_id",
        "practice_subcategory_id",
        "event_format_id",
        "languages",
        "attendance_mode",
        "country_code",
        "tags",
        "organizer_ids",
      ];
      // Tier 2: date-bucket counts come back as a facet on the main query
      // when the caller wants them. The bucket set is precomputed at index
      // time in UTC, so one facet distribution replaces the 7 preset-bucket
      // sub-searches we used to fire.
      const includeDateBucketFacet = parsed.data.skipEventDateFacet !== "true";
      if (includeDateBucketFacet) {
        mainFacets.push("event_date_buckets");
      }

      // Explicit field list: strip `description_text` and `upcoming_dates`
      // from the listing payload. Neither is read by the event card and
      // both are heavy (description_text is an HTML paragraph per doc,
      // upcoming_dates is an array up to the horizon length). Cuts JSON
      // payload roughly in half without affecting rendering.
      const listingAttributes = [
        "series_id",
        "canonical_event_id",
        "slug",
        "title",
        "cover_image_path",
        "attendance_mode",
        "event_timezone",
        "languages",
        "tags",
        "practice_category_id",
        "practice_subcategory_id",
        "event_format_id",
        "visibility",
        "schedule_kind",
        "sibling_count",
        "earliest_upcoming_ts",
        "earliest_upcoming_end_ts",
        "date_only",
        "_geo",
        "city",
        "country_code",
        "organizers",
      ];

      const queries: Parameters<typeof app.meiliService.multiSearchSeries>[0] = [
        {
          q: parsed.data.q ?? "",
          filter: seriesFilters,
          facets: mainFacets,
          sort: sortExpression ? [sortExpression] : undefined,
          hitsPerPage: parsed.data.pageSize,
          page: parsed.data.page,
          attributesToRetrieve: listingAttributes,
        },
      ];

      // Disjunctive-style variant for the date-bucket facet: when an
      // eventDate preset is active, the main query's bucket distribution
      // only counts rows matching that preset (so "Today 73" becomes
      // "Today 149" after clicking it, and other chips collapse). The
      // preset chips should instead show "what you'd see if you toggled
      // this preset off" counts — same semantics as the other facet
      // groups. Fire one extra variant with the eventDate filter stripped
      // and read the bucket facet from it when present.
      //
      // The default listing (no chip, no date filter) leaves out events
      // that started on an earlier local day and are still running, but
      // the chips include them, so their counts also come from a variant
      // with the chip semantics.
      let dateBucketVariantIndex: number | null = null;
      const mainIsDefaultListing = isDefaultListing({
        ...baseFilterInput,
        selectedEventDatePresets: eventDatePresets,
      });
      if (includeDateBucketFacet && (eventDatePresets.length > 0 || mainIsDefaultListing)) {
        const dateBucketVariantFilters = buildSeriesMeiliFilters({
          ...baseFilterInput,
          selectedEventDatePresets: [],
          includeInProgress: true,
        });
        if (!showUnlisted) {
          dateBucketVariantFilters.push(`visibility = "public"`);
        }
        dateBucketVariantIndex = queries.length;
        queries.push({
          q: parsed.data.q ?? "",
          filter: dateBucketVariantFilters,
          facets: ["event_date_buckets"],
          hitsPerPage: 0,
          page: 1,
        });
      }

      const disjunctiveResultIndexes = new Map<DisjunctiveGroup, number>();
      for (const group of disjunctiveGroups) {
        const variantFilters = buildSeriesMeiliFilters({
          ...baseFilterInput,
          ...disjunctiveOverride(group),
          selectedEventDatePresets: eventDatePresets,
        });
        if (!showUnlisted) {
          variantFilters.push(`visibility = "public"`);
        }
        disjunctiveResultIndexes.set(group, queries.length);
        queries.push({
          q: parsed.data.q ?? "",
          filter: variantFilters,
          facets: [DISJUNCTIVE_GROUP_META[group].meiliAttribute],
          hitsPerPage: 0,
          page: 1,
        });
      }

      const multiResult = await app.meiliService.multiSearchSeries(queries);
      const mainResult = multiResult[0];
      const result = mainResult;
      const seriesHits = mainResult.hits;
      const totalHits = mainResult.totalHits ?? seriesHits.length;

      const disjunctiveFacets: Record<string, Record<string, number>> = {};
      for (const [group, idx] of disjunctiveResultIndexes) {
        const meta = DISJUNCTIVE_GROUP_META[group];
        const distribution = multiResult[idx]?.facetDistribution?.[meta.meiliAttribute] ?? {};
        disjunctiveFacets[meta.responseKey] = distribution;
      }

      const eventDateFacet: Record<string, number> = {};
      if (includeDateBucketFacet) {
        const bucketDistribution =
          (dateBucketVariantIndex !== null
            ? multiResult[dateBucketVariantIndex]?.facetDistribution?.event_date_buckets
            : mainResult.facetDistribution?.event_date_buckets) ?? {};
        for (const preset of EVENT_DATE_PRESETS) {
          eventDateFacet[preset] = bucketDistribution[preset] ?? 0;
        }
      }

      const payload = {
        hits: seriesHits.map((doc) => ({
          // occurrenceId retained for client-compat; each "hit" is now a
          // series, so we use series_id here. The client already also
          // consumes event.seriesId.
          occurrenceId: doc.series_id,
          startsAtUtc: doc.earliest_upcoming_ts
            ? new Date(doc.earliest_upcoming_ts).toISOString()
            : new Date().toISOString(),
          endsAtUtc: doc.earliest_upcoming_end_ts
            ? new Date(doc.earliest_upcoming_end_ts).toISOString()
            : doc.earliest_upcoming_ts
              ? new Date(doc.earliest_upcoming_ts).toISOString()
              : new Date().toISOString(),
          event: {
            id: doc.canonical_event_id,
            slug: doc.slug,
            title: doc.title,
            coverImageUrl: doc.cover_image_path ?? null,
            attendanceMode: doc.attendance_mode,
            eventTimezone: doc.event_timezone,
            languages: doc.languages,
            tags: doc.tags,
            practiceCategoryId: doc.practice_category_id,
            practiceSubcategoryId: doc.practice_subcategory_id,
            eventFormatId: doc.event_format_id,
            visibility: doc.visibility,
            isImported: false,
            importSource: null as string | null,
            externalUrl: null as string | null,
            lastSyncedAt: null as string | null,
            scheduleKind: doc.schedule_kind as "single" | "recurring",
            siblingCount: doc.sibling_count ?? 1,
            seriesId: doc.series_id,
            dateOnly: doc.date_only === true,
          },
          location: doc._geo || doc.city || doc.country_code
            ? {
                formatted_address: null,
                city: doc.city,
                country_code: doc.country_code,
                lat: doc._geo?.lat ?? null,
                lng: doc._geo?.lng ?? null,
              }
            : null,
          organizers: doc.organizers ?? [],
        })),
        totalHits,
        facets: {
          practiceCategoryId: result.facetDistribution?.practice_category_id ?? {},
          practiceSubcategoryId: result.facetDistribution?.practice_subcategory_id ?? {},
          eventFormatId: result.facetDistribution?.event_format_id ?? {},
          languages: result.facetDistribution?.languages ?? {},
          attendanceMode: result.facetDistribution?.attendance_mode ?? {},
          countryCode: result.facetDistribution?.country_code ?? {},
          tags: result.facetDistribution?.tags ?? {},
          organizerId: result.facetDistribution?.organizer_ids ?? {},
          eventDate: eventDateFacet,
        },
        disjunctiveFacets,
        pagination: {
          page: parsed.data.page,
          pageSize: parsed.data.pageSize,
          totalPages: Math.max(Math.ceil(totalHits / parsed.data.pageSize), 1),
        },
      };
      setSearchCache("events_search", cacheKeyPayload, payload);
      return payload;
    } catch (error) {
      request.log.warn({ err: error, msg: "events.search.meili_failed_using_fallback" });
      const fallback = await searchEventsFallback(app.db, {
        q: parsed.data.q,
        from: from ?? now.toISO()!,
        to: to ?? now.plus({ days: 365 }).toISO()!,
        practiceCategoryIds,
        practiceSubcategoryId: parsed.data.practiceSubcategoryId,
        eventFormatIds,
        tags,
        languages,
        attendanceMode: attendanceModes.length === 1 ? attendanceModes[0] : undefined,
        organizerId: parsed.data.organizerId,
        countryCodes,
        city: cityFilters.join(","),
        hasGeo,
        page: parsed.data.page,
        pageSize: parsed.data.pageSize,
        sort: normalizedSort === "relevance" ? "startsAtAsc" : normalizedSort,
      });
      const payload = {
        ...fallback,
        facets: {
          ...fallback.facets,
          eventDate: {},
        },
      };
      setSearchCache("events_search", cacheKeyPayload, payload);
      return payload;
    } finally {
      const durationMs = Date.now() - startedAt;
      recordSearchDuration(durationMs);
      request.log.info(
        {
          duration_ms: durationMs,
          includePast,
          page: parsed.data.page,
          pageSize: parsed.data.pageSize,
        },
        "events.search.timing",
      );
    }
  });

  // Sitemap source: every indexable event page (same isEventIndexable()
  // predicate as the detail endpoint's seo.indexable). Public data only.
  app.get("/seo/sitemap/events", async (_request, reply) => {
    const items = await listIndexableEventsForSitemap(app.db);
    reply.header("Cache-Control", "public, max-age=600");
    return { items, generatedAt: new Date().toISOString() };
  });

  // Where a renamed event lives now (event_slug_history). The web event page
  // asks this when /events/:slug is not found and answers with a permanent
  // redirect.
  app.get("/events/:slug/redirect", async (request, reply) => {
    const parsed = z.object({ slug: z.string().min(1).max(200) }).safeParse(request.params);
    if (!parsed.success) {
      reply.code(400);
      return logValidation(request, parsed.error);
    }
    const slug = await getEventSlugRedirect(app.db, parsed.data.slug);
    if (!slug) {
      reply.code(404);
      return { error: "not_found" };
    }
    return { slug };
  });

  app.get("/events/:slug", async (request, reply) => {
    const parsed = z.object({ slug: z.string().min(1) }).safeParse(request.params);
    if (!parsed.success) {
      reply.code(400);
      return logValidation(request, parsed.error);
    }

    if (request.headers.authorization) {
      try {
        await app.authenticate(request);
      } catch {
        // Keep public details accessible even when optional auth fails.
      }
    }

    const event = await getEventBySlug(app.db, parsed.data.slug, {
      includeNonPublic: Boolean(request.auth?.isEditor),
    });
    if (!event) {
      reply.code(404);
      return { error: "not_found" };
    }

    // Compute canEdit for authenticated users
    let canEdit = false;
    if (request.auth) {
      if (request.auth.isAdmin) {
        canEdit = true;
      } else if (request.auth.isEditor) {
        const userId = await resolveUserId(app.db, request.auth);
        canEdit = await canUserEditEvent(app.db, userId, event.event.id);
      }
    }

    const cadence = deriveSeriesCadence(event.event, event.occurrences.upcoming);
    // SEO round 3: link the city to its landing page (Proposal B) and the
    // series to its hub (Proposal A1) when they exist.
    const [cityPage, hubSlug] = await Promise.all([
      getCityPagePath(app.db, event.defaultLocation?.country_code, event.defaultLocation?.city),
      getCurrentHubSlug(app.db, (event.event as { series_id?: string | null }).series_id),
    ]);

    // Strip siblingEvents from the outgoing payload — it's an internal helper
    // for cadence derivation, not something clients need.
    const { siblingEvents: _siblingEvents, series, ...eventRest } = event;
    return {
      ...eventRest,
      canEdit,
      series: { ...series, cadence, hubSlug },
      cityPage,
      organizers: event.organizers.map((row) => ({
        ...row,
        id: row.organizer_id,
        slug: row.organizer_slug,
        name: row.organizer_name,
        avatarPath: row.organizer_avatar_path,
        roleId: row.role_id,
        roleKey: row.role_key,
        roleLabel: row.role_label,
      })),
      event: {
        ...withDateOnly(event.event as typeof event.event & { date_only?: boolean }),
        coverImageUrl: event.event.cover_image_path ?? null,
        eventFormatId: event.event.event_format_id ?? null,
        isImported: event.event.is_imported,
        importSource: event.event.import_source,
        externalUrl: event.event.external_url,
        lastSyncedAt: event.event.updated_at,
      },
    };
  });

  // The link an event will get, computed exactly as the save will compute it
  // (forms show it while the title is typed). See db/eventSlugRepo.ts.
  app.post("/events/slug-preview", async (request, reply) => {
    await app.requireEditor(request);
    const parsed = slugPreviewSchema.safeParse(request.body);
    if (!parsed.success) {
      reply.code(400);
      return logValidation(request, parsed.error);
    }
    const body = parsed.data;
    const auth = request.auth!;
    const userId = await resolveUserId(app.db, auth);

    const stored = body.eventId ? await getStoredSlugState(app.db, body.eventId) : null;
    if (body.eventId && !stored) {
      reply.code(404);
      return { error: "not_found" };
    }
    if (stored && !auth.isAdmin) {
      await requireEventAccess(app.db, userId, stored.id, false);
    }
    const canEdit = !stored || auth.isAdmin || (await isEventOwner(app.db, userId, stored.id));
    const everPublished = stored ? wasEverPublished(stored) : false;
    const base = { canEdit, everPublished };

    if (body.slug !== undefined && body.slug !== stored?.slug) {
      const check = await checkManualSlug(app.db, body.slug, stored?.id ?? null);
      return { ...base, slug: body.slug, mode: "manual", ...(check.ok ? {} : { error: check.error }) };
    }
    if (stored && !slugFollowsTitle(stored)) {
      return { ...base, slug: stored.slug, mode: stored.slug_is_manual ? "manual" : "frozen" };
    }

    const title = body.title?.trim() || stored?.title || "";
    if (!title) return { ...base, slug: null, mode: "auto" };

    // Mirror the save: PATCH with coordinates writes locationCity onto the
    // venue; otherwise the city comes from the chosen location row.
    let city: string | null | undefined;
    let locationId: string | null | undefined;
    if (stored && body.locationLat != null && body.locationLng != null) city = body.locationCity ?? null;
    else if (body.locationId !== undefined) locationId = body.locationId;
    else city = stored?.city ?? null;

    const timezone = body.eventTimezone || stored?.event_timezone || "UTC";
    let startDate: string | null;
    if (body.scheduleKind === "recurring" && body.rruleDtstartLocal) startDate = body.rruleDtstartLocal.slice(0, 10);
    else if (body.scheduleKind === "single" && body.singleStartAt) startDate = localStartDate(body.singleStartAt, timezone);
    else startDate = stored ? localStartDate(stored.start_at, stored.event_timezone) : null;

    const slug = await computeAutoSlug(
      app.db,
      {
        title,
        attendanceMode: body.attendanceMode ?? stored?.attendance_mode ?? null,
        ...(city !== undefined ? { city } : {}),
        locationId: locationId ?? null,
        organizerId: body.organizerIds ? body.organizerIds[0] ?? null : stored?.organizer_id ?? null,
        startDate,
      },
      stored?.id ?? null,
    );
    return { ...base, slug, mode: "auto" };
  });

  app.post("/events", async (request, reply) => {
    await app.requireEditor(request);

    const parsed = createEventSchema.safeParse(request.body);
    if (!parsed.success) {
      reply.code(400);
      return logValidation(request, parsed.error);
    }

    const auth = request.auth!;
    const userId = await findOrCreateUserBySub(app.db, auth.sub, auth.name ?? auth.preferredUsername, auth.email, auth.roles);
    const { duplicateOf, ...createInput } = parsed.data;
    let normalizedInput = {
      ...createInput,
      coverImagePath: resolveCoverImagePath(createInput),
    };
    const serviceAccount = await isServiceAccount(app.db, auth.sub);

    // Manage "Duplicate": same permission as editing the source. The copy is
    // always a manual event: import linkage is dropped, and the series is
    // decided here (only copies of manual events may join the source's series,
    // since an imported series id belongs to the importer). The source's venue
    // is cloned so editing the copy's coordinates never moves the original.
    let duplicateSource: Awaited<ReturnType<typeof getEventById>> = null;
    let joinedSeries = false;
    if (duplicateOf) {
      if (serviceAccount) {
        reply.code(400);
        return { error: "duplicate_not_allowed_for_service_account" };
      }
      duplicateSource = await getEventById(app.db, duplicateOf.sourceEventId);
      if (!duplicateSource) {
        reply.code(404);
        return { error: "duplicate_source_not_found" };
      }
      if (!auth.isAdmin) {
        await requireEventAccess(app.db, userId, duplicateSource.id, false);
      }

      joinedSeries = duplicateOf.joinSeries && !isImportedSource(duplicateSource);
      normalizedInput = {
        ...normalizedInput,
        externalSource: undefined,
        externalId: undefined,
        isImported: undefined,
        importSource: undefined,
        seriesId: joinedSeries ? duplicateSource.series_id : undefined,
      };

      if (normalizedInput.locationId) {
        const sourceLocation = await getEventDefaultLocation(app.db, duplicateSource.id);
        if (sourceLocation && sourceLocation.id === normalizedInput.locationId) {
          const clone = await createLocation(app.db, {
            label: sourceLocation.label,
            formattedAddress: sourceLocation.formatted_address ?? "",
            countryCode: sourceLocation.country_code,
            city: sourceLocation.city,
            lat: Number(sourceLocation.lat),
            lng: Number(sourceLocation.lng),
          });
          normalizedInput = { ...normalizedInput, locationId: clone.id };
        }
      }
    }

    // Guard against the "importer token posts a non-imported event" loophole
    // that produced the 4 anomalous rows on 2026-02-26 (import source + id
    // blank, so the unique-pair dedup couldn't trigger and duplicates slipped
    // through). A service-account caller MUST identify the upstream row.
    if (serviceAccount) {
      if (!normalizedInput.externalSource || !normalizedInput.externalId) {
        reply.code(400);
        return { error: "service_account_missing_external_ref" };
      }
    }

    if (normalizedInput.externalSource && normalizedInput.externalId) {
      const existing = await getEventByExternalRef(
        app.db,
        normalizedInput.externalSource,
        normalizedInput.externalId,
      );
      if (existing) {
        reply.code(409);
        return {
          error: "external_ref_conflict",
          externalSource: normalizedInput.externalSource,
          externalId: normalizedInput.externalId,
        };
      }
    }

    if (normalizedInput.slug !== undefined) {
      const check = await checkManualSlug(app.db, normalizedInput.slug, null);
      if (!check.ok) {
        const { status, body } = manualSlugError(check);
        reply.code(status);
        return body;
      }
    }

    let event;
    try {
      event = await createEvent(app.db, userId, normalizedInput as CreateEventInput);
    } catch (error) {
      if (normalizedInput.slug !== undefined && isSlugUniqueViolation(error, "events")) {
        reply.code(409);
        return { error: "slug_taken" };
      }
      if (isExternalRefConflict(error)) {
        reply.code(409);
        return {
          error: "external_ref_conflict",
          externalSource: normalizedInput.externalSource ?? null,
          externalId: normalizedInput.externalId ?? null,
        };
      }
      throw error;
    }

    if (normalizedInput.organizerRoles.length) {
      await setEventOrganizers(app.db, event.id, normalizedInput.organizerRoles);
    }

    if (normalizedInput.locationId !== undefined) {
      await setEventDefaultLocation(app.db, event.id, normalizedInput.locationId ?? null);
    }

    recordActivity(app.db, request, {
      action: duplicateSource ? "event.duplicate" : "event.create",
      targetType: "event",
      targetId: event.id,
      targetLabel: event.title,
      snapshot: event as unknown as Record<string, unknown>,
      ...(duplicateSource
        ? {
            metadata: {
              sourceEventId: duplicateSource.id,
              sourceSlug: duplicateSource.slug,
              sourceTitle: duplicateSource.title,
              joinedSeries,
            },
          }
        : {}),
    });

    reply.code(201);
    return withDateOnly(event);
  });

  app.patch("/events/:id", async (request, reply) => {
    await app.requireEditor(request);

    const params = z.object({ id: z.string().uuid() }).safeParse(request.params);
    if (!params.success) {
      reply.code(400);
      return logValidation(request, params.error);
    }

    const auth = request.auth!;
    if (!auth.isAdmin) {
      const userId = await resolveUserId(app.db, auth);
      await requireEventAccess(app.db, userId, params.data.id, false);
    }

    const parsed = updateEventSchema.safeParse(request.body);
    if (!parsed.success) {
      reply.code(400);
      return logValidation(request, parsed.error);
    }

    const forceFlag = z.object({ force: z.boolean().default(false) }).safeParse(request.body).data?.force ?? false;

    const normalizedInput = {
      ...parsed.data,
      coverImagePath: resolveCoverImagePath(parsed.data),
    };

    const [previousEvent, previousLocation] = await Promise.all([
      getEventById(app.db, params.data.id),
      getEventDefaultLocation(app.db, params.data.id),
    ]);

    // Hand-set slug: owner or admin only, checked before anything is written.
    let manualSlug: string | null = null;
    if (previousEvent && normalizedInput.slug !== undefined && normalizedInput.slug !== previousEvent.slug) {
      if (!auth.isAdmin) {
        const ownerId = await resolveUserId(app.db, auth);
        if (!(await isEventOwner(app.db, ownerId, params.data.id))) {
          reply.code(403);
          return { error: "slug_edit_forbidden" };
        }
      }
      const check = await checkManualSlug(app.db, normalizedInput.slug, params.data.id);
      if (!check.ok) {
        const { status, body } = manualSlugError(check);
        reply.code(status);
        return body;
      }
      manualSlug = normalizedInput.slug;
    }

    // Detachment logic: if imported + not yet detached + content fields actually changed → detach
    // Skip detachment for service accounts (e.g. the importer syncing its own events)
    const serviceAccount = await isServiceAccount(app.db, auth.sub);
    if (!serviceAccount && previousEvent && previousEvent.is_imported && !(previousEvent as { detached_from_import?: boolean }).detached_from_import) {
      const prev = previousEvent as Record<string, unknown>;
      const differs = (key: string, inputKey?: string) => {
        const newVal = (normalizedInput as Record<string, unknown>)[inputKey ?? key];
        if (newVal === undefined) return false;
        const oldVal = prev[key];
        // Treat null/undefined/"" as equivalent for comparison
        const norm = (v: unknown) => (v === null || v === undefined || v === "") ? null : typeof v === "object" ? JSON.stringify(v) : String(v);
        return norm(newVal) !== norm(oldVal);
      };
      const contentChanged = differs("title")
        || differs("description_json", "descriptionJson")
        || differs("schedule_kind", "scheduleKind")
        || differs("rrule")
        || differs("single_start_at", "singleStartAt")
        || differs("single_end_at", "singleEndAt")
        || (normalizedInput.locationId !== undefined && String(normalizedInput.locationId ?? "") !== String(previousLocation?.id ?? ""));

      if (contentChanged) {
        const detachUserId = await resolveUserId(app.db, auth);
        await app.db.query(
          `update events set detached_from_import = true, detached_at = now(), detached_by_user_id = $2 where id = $1`,
          [params.data.id, detachUserId],
        );
        // Detach bumps events.updated_at via the trigger; sync the series cache
        // here so the listing page doesn't render stale fields if updateEvent
        // below later throws (e.g. external_ref_conflict 409). The metadata
        // branch further down also calls sync, but only on the happy path.
        void syncSeriesForEvent(app.db, app.meiliService, params.data.id, "detach", null).catch((err) => {
          console.error(`[patch.event] detach sync failed for ${params.data.id}:`, err);
        });
      }
    }



    let event;
    try {
      event = await updateEvent(app.db, params.data.id, normalizedInput as UpdateEventInput);
    } catch (error) {
      if (isExternalRefConflict(error)) {
        reply.code(409);
        return {
          error: "external_ref_conflict",
          externalSource: normalizedInput.externalSource ?? null,
          externalId: normalizedInput.externalId ?? null,
        };
      }
      throw error;
    }

    if (!event) {
      reply.code(404);
      return { error: "not_found" };
    }

    if (normalizedInput.organizerRoles) {
      await setEventOrganizers(app.db, params.data.id, normalizedInput.organizerRoles);
    }

    // Location handling: if detail fields (lat/lng) are provided, update or create the location record
    const locDetails = z.object({
      locationLat: z.number().nullable().optional(),
      locationLng: z.number().nullable().optional(),
      locationCity: plainText(z.string().nullable().optional()),
      locationCountry: z.string().nullable().optional(),
      locationAddress: plainText(z.string().nullable().optional()),
      locationLabel: plainText(z.string().nullable().optional()),
    }).safeParse(request.body).data;

    let newLocationCreated = false;
    if (locDetails?.locationLat != null && locDetails?.locationLng != null) {
      const lat = locDetails.locationLat;
      const lng = locDetails.locationLng;
      const city = locDetails.locationCity ?? null;
      const country = locDetails.locationCountry ?? null;
      const address = locDetails.locationAddress ?? "";

      if (previousLocation) {
        // Update in-place
        await updateLocation(app.db, previousLocation.id, { formattedAddress: address, countryCode: country, city, lat, lng });
      } else {
        // No existing location — create one and link it
        const newLoc = await createLocation(app.db, { formattedAddress: address, countryCode: country, city, lat, lng });
        await setEventDefaultLocation(app.db, params.data.id, newLoc.id);
        newLocationCreated = true;
      }
    } else if (normalizedInput.locationId !== undefined) {
      await setEventDefaultLocation(app.db, params.data.id, normalizedInput.locationId ?? null);
    }

    // Slug: a hand-set one wins; otherwise a never-published event without a
    // hand-set slug follows its title (judged on the event as it was before
    // this save, so the save that publishes still renames). Done before any
    // indexing below so search sees the final slug.
    if (previousEvent) {
      if (manualSlug) {
        const result = await setManualSlug(app.db, params.data.id, manualSlug, previousEvent);
        if (!result.ok) {
          reply.code(409);
          return { error: "slug_taken" };
        }
        event.slug = manualSlug;
        (event as typeof event & { slug_is_manual?: boolean }).slug_is_manual = true;
      } else {
        const slug = await refreshAutoSlug(app.db, params.data.id, previousEvent);
        if (slug) event.slug = slug;
      }
    }

    const skipSearch = z.object({ skipSearch: z.coerce.boolean().default(false) })
      .safeParse(request.query).data?.skipSearch ?? false;

    // Capture the pre-update series_id so series sync can also refresh the
    // series this event was moved *away from* (otherwise its aggregate row
    // keeps this event as a phantom sibling — observed in production drift
    // on 2026-04-15 where bulk series collapses left ~300 stale rows).
    const previousSeriesId =
      (previousEvent as { series_id?: string | null } | null | undefined)?.series_id ?? null;
    const currentSeriesId =
      (event as { series_id?: string | null } | null | undefined)?.series_id ?? null;
    const seriesIdChanged =
      Boolean(previousEvent) && previousSeriesId !== currentSeriesId;

    // Meili sync on this path is fire-and-forget so the PATCH response
    // returns quickly. The waitForTask polling during Meili indexing is the
    // dominant latency (~1–3s on recurring events); running it after the
    // response cuts save time to ~300–500ms. Tradeoff: a newly-saved event
    // may take a second or two to appear in search results.
    if (previousEvent && event.status === "published") {
      if (previousEvent.status !== "published") {
        // Transition to published — regenerate occurrences (DB sync, Meili async)
        await regenerateOccurrences(
          app.db,
          app.meiliService,
          params.data.id,
          skipSearch,
          previousSeriesId,
          true,
        );
      } else {
        const scheduleChanged = hasScheduleShapeChanges(previousEvent, event);
        const locationChanged = newLocationCreated || (normalizedInput.locationId !== undefined &&
          normalizedInput.locationId !== (previousLocation?.id ?? null));

        if (scheduleChanged || locationChanged) {
          await regenerateOccurrences(
            app.db,
            app.meiliService,
            params.data.id,
            skipSearch,
            previousSeriesId,
            true,
          );
        } else {
          // Metadata-only change — fire-and-forget Meili resync
          void (async () => {
            try {
              if (!skipSearch) {
                await app.meiliService.upsertOccurrencesForEvent(app.db, params.data.id);
              }
              await syncSeriesForEvent(
                app.db,
                app.meiliService,
                params.data.id,
                "update.metadata",
                previousSeriesId,
                skipSearch,
              );
              if (!skipSearch) clearSearchCache();
            } catch (err) {
              console.error(
                `[patch.event][async] metadata meili sync failed for ${params.data.id}:`,
                err,
              );
            }
          })();
        }
      }
    } else if (previousEvent && previousEvent.status === "published"
               && (event.status === "archived" || event.status === "draft" || event.status === "cancelled")) {
      void (async () => {
        try {
          if (!skipSearch) {
            await app.meiliService.deleteOccurrencesByEventId(params.data.id);
          }
          await syncSeriesForEvent(
            app.db,
            app.meiliService,
            params.data.id,
            "update.deactivate",
            previousSeriesId,
            skipSearch,
          );
          if (!skipSearch) clearSearchCache();
        } catch (err) {
          console.error(
            `[patch.event][async] deactivate meili sync failed for ${params.data.id}:`,
            err,
          );
        }
      })();
    } else if (seriesIdChanged && previousSeriesId) {
      // series_id edited on a non-published event — no occurrence index
      // impact, but the previous series row still needs to drop this event
      // from its aggregates.
      void syncSeriesForEvent(
        app.db,
        app.meiliService,
        params.data.id,
        "update.seriesMove",
        previousSeriesId,
        skipSearch,
      ).catch((err) => {
        console.error(
          `[patch.event][async] seriesMove sync failed for ${params.data.id}:`,
          err,
        );
      });
    }

    recordActivity(app.db, request, {
      action: "event.edit",
      targetType: "event",
      targetId: params.data.id,
      targetLabel: event.title,
      snapshot: event as unknown as Record<string, unknown>,
      metadata: previousEvent && event.visibility !== previousEvent.visibility
        ? { visibilityChange: { old: previousEvent.visibility, new: event.visibility } }
        : undefined,
    });

    return withDateOnly(event);
  });

  app.post("/events/:id/publish", async (request, reply) => {
    await app.requireEditor(request);

    const skipSearch = z.object({ skipSearch: z.coerce.boolean().default(false) })
      .safeParse(request.query).data?.skipSearch ?? false;

    if (enforceWriteRateLimit(request, reply, "publish",
      skipSearch ? WRITE_RATE_LIMIT_BULK_MAX : 30)) return reply;

    const params = z.object({ id: z.string().uuid() }).safeParse(request.params);
    if (!params.success) {
      reply.code(400);
      return logValidation(request, params.error);
    }

    const auth = request.auth!;
    if (!auth.isAdmin) {
      const userId = await resolveUserId(app.db, auth);
      await requireEventAccess(app.db, userId, params.data.id, false);
    }

    try {
      await publishEvent(app.db, app.meiliService, params.data.id, skipSearch);
    } catch (error) {
      if (error instanceof Error && error.message === "event_expired_for_publish") {
        reply.code(400);
        return { error: "event_expired_for_publish" };
      }
      throw error;
    }
    recordPublish();
    recordActivity(app.db, request, {
      action: "event.publish",
      targetType: "event",
      targetId: params.data.id,
      metadata: {},
    });
    return { ok: true };
  });

  app.post("/events/:id/unpublish", async (request, reply) => {
    await app.requireEditor(request);
    if (enforceWriteRateLimit(request, reply, "unpublish", 30)) return reply;

    const params = z.object({ id: z.string().uuid() }).safeParse(request.params);
    if (!params.success) {
      reply.code(400);
      return logValidation(request, params.error);
    }

    const auth = request.auth!;
    if (!auth.isAdmin) {
      const userId = await resolveUserId(app.db, auth);
      await requireEventAccess(app.db, userId, params.data.id, false);
    }

    await unpublishEvent(app.db, app.meiliService, params.data.id);
    recordActivity(app.db, request, {
      action: "event.unpublish",
      targetType: "event",
      targetId: params.data.id,
    });
    return { ok: true };
  });

  app.post("/events/:id/cancel", async (request, reply) => {
    await app.requireEditor(request);
    if (enforceWriteRateLimit(request, reply, "cancel", 30)) return reply;

    const params = z.object({ id: z.string().uuid() }).safeParse(request.params);
    if (!params.success) {
      reply.code(400);
      return logValidation(request, params.error);
    }

    const auth = request.auth!;
    if (!auth.isAdmin) {
      const userId = await resolveUserId(app.db, auth);
      await requireEventAccess(app.db, userId, params.data.id, false);
    }

    await cancelEvent(app.db, app.meiliService, params.data.id);
    recordActivity(app.db, request, {
      action: "event.cancel",
      targetType: "event",
      targetId: params.data.id,
    });
    return { ok: true };
  });

  app.post("/events/:id/archive", async (request, reply) => {
    await app.requireEditor(request);
    if (enforceWriteRateLimit(request, reply, "archive", 30)) return reply;

    const params = z.object({ id: z.string().uuid() }).safeParse(request.params);
    if (!params.success) {
      reply.code(400);
      return logValidation(request, params.error);
    }

    const auth = request.auth!;
    if (!auth.isAdmin) {
      const userId = await resolveUserId(app.db, auth);
      await requireEventAccess(app.db, userId, params.data.id, false);
    }

    await archiveEvent(app.db, app.meiliService, params.data.id);
    recordActivity(app.db, request, {
      action: "event.archive",
      targetType: "event",
      targetId: params.data.id,
    });
    return { ok: true };
  });

  app.delete("/events/:id", async (request, reply) => {
    await app.requireEditor(request);

    const params = z.object({ id: z.string().uuid() }).safeParse(request.params);
    if (!params.success) {
      reply.code(400);
      return logValidation(request, params.error);
    }

    const auth = request.auth!;
    const userId = await resolveUserId(app.db, auth);

    if (!auth.isAdmin) {
      await requireEventAccess(app.db, userId, params.data.id, false);
    }

    // Only allow deletion of draft or archived events
    const event = await getEventById(app.db, params.data.id);
    if (!event) {
      reply.code(404);
      return { error: "not_found" };
    }
    if (event.status !== "draft" && event.status !== "archived") {
      reply.code(400);
      return { error: "delete_only_draft_or_archived" };
    }

    // Capture series_id before the DELETE — the parent row will be gone
    // before the series refresh runs and we still need to rebuild or drop
    // the event_series row for remaining siblings.
    const seriesId = event.series_id;

    // Snapshot before deletion for audit trail
    recordActivity(app.db, request, {
      action: "event.delete",
      targetType: "event",
      targetId: params.data.id,
      targetLabel: event.title,
      snapshot: event as unknown as Record<string, unknown>,
    });

    // Hard delete with cascading cleanup
    await app.db.query(`DELETE FROM event_occurrences WHERE event_id = $1`, [params.data.id]);
    await app.db.query(`DELETE FROM event_organizers WHERE event_id = $1`, [params.data.id]);
    await app.db.query(`DELETE FROM event_locations WHERE event_id = $1`, [params.data.id]);
    await app.db.query(`DELETE FROM event_users WHERE event_id = $1`, [params.data.id]);
    await app.db.query(`DELETE FROM events WHERE id = $1`, [params.data.id]);

    try {
      await app.meiliService.deleteOccurrencesByEventId(params.data.id);
    } catch { /* ignore */ }
    if (seriesId) {
      await syncSeriesAfterHardDelete(app.db, app.meiliService, seriesId);
    }
    clearSearchCache();

    return reply.code(204).send();
  });
};

export default eventRoutes;
