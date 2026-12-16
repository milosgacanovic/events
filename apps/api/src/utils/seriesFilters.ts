import type { EventDatePreset } from "./eventDatePresets";

export type SeriesFilterInput = {
  fromUtc: string;
  toUtc: string;
  practiceCategoryIds?: string[];
  practiceSubcategoryId?: string;
  eventFormatIds?: string[];
  tags: string[];
  languages: string[];
  attendanceModes?: string[];
  organizerId?: string;
  countryCodes?: string[];
  cities?: string[];
  hasGeo?: boolean;
  geoLat?: number;
  geoLng?: number;
  geoRadius?: number;
  bbox?: { south: number; west: number; north: number; east: number };
  selectedEventDatePresets: EventDatePreset[];
  /**
   * Show series whose current occurrence started on an earlier local day and
   * is still running (host page). Chips and visitor date filters always do.
   */
  includeInProgress?: boolean;
  /** Clock for the upcoming checks; defaults to Date.now(). */
  nowMs?: number;
};

/** A visitor-picked date arrives as `YYYY-MM-DDT00:00:00.000Z` (from) / `T23:59:59.999Z` (to). */
const DAY_START_MARKER = /T00:00:00(\.0+)?Z$/;
const DAY_END_MARKER = /T23:59:59(\.9+)?Z$/;

/**
 * Default listing: no date chip and no visitor date filter. It shows what is
 * coming up (not ended, local start date today or later); everything else
 * shows any occurrence that has not ended, including multi-day events in
 * progress.
 */
export function isDefaultListing(input: SeriesFilterInput): boolean {
  return (
    !input.includeInProgress &&
    input.selectedEventDatePresets.length === 0 &&
    !DAY_START_MARKER.test(input.fromUtc) &&
    !DAY_END_MARKER.test(input.toUtc)
  );
}

/**
 * Meili filter set for the series index. Shared by /events/search (list)
 * and /map/clusters so both paths produce identical totals for the same
 * user-facing filter state.
 *
 *   - Dates are event-local: `upcoming_dates` holds every local date a
 *     not-ended occurrence covers (seriesTimeFields.ts). A visitor-picked
 *     range (day markers) is matched date for date. A `from` instant ("now")
 *     starts one day earlier, because local "today" anywhere on Earth is the
 *     UTC date or the day before/after; the end-time clause below does the
 *     exact cut.
 *   - Upcoming = not ended, checked at query time so an event leaves search
 *     the moment it ends: `listed_until_ts > now` in the default listing,
 *     `last_upcoming_end_ts > now` otherwise. Docs written before these
 *     fields existed (NOT EXISTS) pass until the next rebuild.
 *   - Ranges over 400 days (includePast) fall back to `earliest_upcoming_ts`.
 *   - Date presets filter on `event_date_buckets`, the same attribute whose
 *     facet distribution drives the chip counts.
 *   - Optional `bbox` adds a `_geoBoundingBox` clause for the map viewport.
 */
export function buildSeriesMeiliFilters(input: SeriesFilterInput): string[] {
  const filters: string[] = [];
  const nowMs = input.nowMs ?? Date.now();

  const fromIsDay = DAY_START_MARKER.test(input.fromUtc);
  const dateList = enumerateDates(input.fromUtc, input.toUtc, fromIsDay ? 0 : 1);
  if (dateList && dateList.length > 0) {
    // Meili applies array filters with implicit OR across elements, so
    // `upcoming_dates IN [...]` matches any series whose upcoming_dates
    // array contains at least one of the listed YYYY-MM-DD strings.
    filters.push(`upcoming_dates IN [${dateList.map((d) => JSON.stringify(d)).join(",")}]`);
    const field = isDefaultListing(input) ? "listed_until_ts" : "last_upcoming_end_ts";
    filters.push(`(${field} > ${nowMs} OR ${field} NOT EXISTS)`);
  } else {
    // Range too wide (> 400 days, e.g. includePast=1970-…) or empty. Fall back to
    // the earliest-upcoming bound so we still drop series with no upcoming
    // dates without exploding the filter expression length.
    filters.push(`earliest_upcoming_ts <= ${Date.parse(input.toUtc)}`);
  }

  if (input.selectedEventDatePresets.length > 0) {
    const presetClauses = input.selectedEventDatePresets
      .map((p) => `event_date_buckets = ${JSON.stringify(p)}`)
      .join(" OR ");
    filters.push(`(${presetClauses})`);
  }

  if (input.practiceCategoryIds?.length === 1) {
    filters.push(`practice_category_id = ${JSON.stringify(input.practiceCategoryIds[0])}`);
  } else if (input.practiceCategoryIds && input.practiceCategoryIds.length > 1) {
    filters.push(
      `(${input.practiceCategoryIds.map((v) => `practice_category_id = ${JSON.stringify(v)}`).join(" OR ")})`,
    );
  }
  if (input.practiceSubcategoryId) {
    filters.push(`practice_subcategory_id = ${JSON.stringify(input.practiceSubcategoryId)}`);
  }
  if (input.eventFormatIds?.length === 1) {
    filters.push(`event_format_id = ${JSON.stringify(input.eventFormatIds[0])}`);
  } else if (input.eventFormatIds && input.eventFormatIds.length > 1) {
    filters.push(
      `(${input.eventFormatIds.map((v) => `event_format_id = ${JSON.stringify(v)}`).join(" OR ")})`,
    );
  }
  if (input.tags.length === 1) {
    filters.push(`tags = ${JSON.stringify(input.tags[0])}`);
  } else if (input.tags.length > 1) {
    filters.push(`(${input.tags.map((t) => `tags = ${JSON.stringify(t)}`).join(" OR ")})`);
  }
  if (input.languages.length === 1) {
    filters.push(`languages = ${JSON.stringify(input.languages[0])}`);
  } else if (input.languages.length > 1) {
    filters.push(`(${input.languages.map((l) => `languages = ${JSON.stringify(l)}`).join(" OR ")})`);
  }
  if (input.attendanceModes?.length === 1) {
    filters.push(`attendance_mode = ${JSON.stringify(input.attendanceModes[0])}`);
  } else if (input.attendanceModes && input.attendanceModes.length > 1) {
    filters.push(
      `(${input.attendanceModes.map((m) => `attendance_mode = ${JSON.stringify(m)}`).join(" OR ")})`,
    );
  }
  if (input.organizerId) {
    filters.push(`organizer_ids = ${JSON.stringify(input.organizerId)}`);
  }
  if (input.countryCodes?.length) {
    const normalized = input.countryCodes.map((v) => v.trim().toLowerCase()).filter(Boolean);
    if (normalized.length === 1) {
      filters.push(`country_code = ${JSON.stringify(normalized[0])}`);
    } else if (normalized.length > 1) {
      filters.push(
        `(${normalized.map((v) => `country_code = ${JSON.stringify(v)}`).join(" OR ")})`,
      );
    }
  }
  if (input.cities?.length === 1) {
    filters.push(`city = ${JSON.stringify(input.cities[0])}`);
  } else if (input.cities && input.cities.length > 1) {
    filters.push(`(${input.cities.map((v) => `city = ${JSON.stringify(v)}`).join(" OR ")})`);
  }
  if (typeof input.hasGeo === "boolean") {
    filters.push(`has_geo = ${input.hasGeo}`);
  }
  if (input.geoLat !== undefined && input.geoLng !== undefined && input.geoRadius !== undefined) {
    filters.push(`_geoRadius(${input.geoLat}, ${input.geoLng}, ${input.geoRadius})`);
  }
  if (input.bbox) {
    // Meili: _geoBoundingBox([topRightLat, topRightLng], [bottomLeftLat, bottomLeftLng]).
    filters.push(
      `_geoBoundingBox([${input.bbox.north}, ${input.bbox.east}], [${input.bbox.south}, ${input.bbox.west}])`,
    );
  }

  return filters;
}

/**
 * Inclusive list of YYYY-MM-DD dates from the UTC date of fromUtc (minus
 * `leadDays`) to the UTC date of toUtc. Returns null when the span exceeds
 * 400 days so the caller can fall back to a bounded filter expression, and
 * [] for an empty or invalid range.
 */
function enumerateDates(fromUtc: string, toUtc: string, leadDays: number): string[] | null {
  const fromMs = Date.parse(fromUtc);
  const toMs = Date.parse(toUtc);
  if (Number.isNaN(fromMs) || Number.isNaN(toMs) || toMs < fromMs) return [];
  const utcDay = (ms: number) => {
    const d = new Date(ms);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  };
  const fromDay = utcDay(fromMs) - leadDays * 86400000;
  const toDay = utcDay(toMs);
  const dayCount = Math.floor((toDay - fromDay) / 86400000) + 1;
  if (dayCount > 400 + leadDays) return null;
  const out: string[] = [];
  for (let i = 0; i < dayCount; i++) {
    out.push(new Date(fromDay + i * 86400000).toISOString().slice(0, 10));
  }
  return out;
}
