# API Contracts (MVP)

Base path: `/api`

## Public
- `GET /api/health`
- `GET /api/meta/taxonomies` (practices taxonomy is currently canonical flat level-1 list)
- `GET /api/meta/cities` (`q`, optional `countryCode`, optional `limit<=20`)
- `GET /api/meta/tags` (`q`, optional `limit<=20`)
- `GET /api/meta/organizer-cities` (`q`, optional `countryCode`, optional `limit<=20`)
- `GET /api/meta/organizer-tags` (`q`, optional `limit<=20`)
- `GET /api/events/search` (returns `hits`, `facets`, `pagination`)
- `GET /api/events/:slug` (includes `seo: { indexable, nextOccurrence }`, see below)
- `GET /api/events/:slug/redirect` (`{ slug }` — current slug of an event that used to live at `:slug`; `404` otherwise. See "Event Slugs")
- `GET /api/seo/sitemap/events` (returns `items: [{ slug, lastmod }]` — every indexable event page)
- `GET /api/seo/sitemap/hosts` (returns `items: [{ slug, lastmod }]` — every indexable host page, see Host Indexability)
- `GET /api/cities/:country/:slug` (city landing page payload; 404 unless the city is owner-approved — see City Pages)
- `GET /api/seo/sitemap/cities` (returns `items: [{ countryCode, slug, lastmod }]` — every indexable city page)
- `GET /api/series/:slug` (series hub payload, or `{ redirectTo }` for an old slug — see Series Hubs)
- `GET /api/seo/sitemap/series` (returns `items: [{ slug, lastmod }]` — every indexable series hub)
- `GET /api/organizers/search` (returns `items`, `facets`, `pagination`)
- `GET /api/organizers/:slug`
- `GET /api/organizers/:slug/redirect` (`{ slug }` — current slug of the host a merged duplicate at `:slug` was folded into; `404` otherwise. See "Host Merges")
- `GET /api/map/clusters`
- `GET /api/geocode/search`
- `GET /api/uploads/*`

## Editor/Admin (Bearer token)
- `GET /api/admin/events` (supports optional `externalSource` + `externalId` pair filter)
- `GET /api/admin/events/:id`
- `GET /api/admin/organizers`
- `GET /api/admin/organizers/:id`
- `POST /api/admin/locations`
- `POST /api/admin/organizers/upsert-external`
- `POST /api/admin/events/:id/organizers/replace`
- `POST /api/organizers`
- `PATCH /api/organizers/:id`
- `POST /api/events`
- `PATCH /api/events/:id`
- `POST /api/events/:id/publish`
- `POST /api/events/:id/unpublish`
- `POST /api/events/:id/cancel`
- `POST /api/uploads`
- `GET /api/profile`
- `PATCH /api/profile`
- `GET /api/profile/alerts`
- `POST /api/profile/alerts`
- `DELETE /api/profile/alerts/:id`

## Admin only
- `POST /api/admin/practices`
- `PATCH /api/admin/practices/:id`
- `POST /api/admin/organizer-roles`
- `PATCH /api/admin/organizer-roles/:id`
- `GET /api/admin/event-formats`
- `POST /api/admin/event-formats`
- `PATCH /api/admin/event-formats/:id`
- `GET /api/admin/ui-labels`
- `PATCH /api/admin/ui-labels`
- `GET /api/admin/alerts/run-dry`

See `constitution.md` in this directory for complete behavior and field-level requirements.

## Search Query Conventions
- `practiceCategoryId`, `eventFormatId`, and `countryCode` accept CSV values for multi-select filters.
  - Example: `practiceCategoryId=<uuid1>,<uuid2>`
  - Example: `eventFormatId=<uuid1>,<uuid2>`
  - Example: `countryCode=de,rs`
- `practiceCategoryId` and `eventFormatId` CSV values are UUID-validated; invalid UUID list returns `400` with `error: "invalid_uuid_list"`.
- `GET /api/events/search` includes cache headers:
  - `Cache-Control: public, max-age=30`
  - `Vary: Authorization`

## Upcoming and Event Dates (search, map, chips)
One definition everywhere: an occurrence is **upcoming until it ends** (`ends_at_utc`; every occurrence has one —
the schedule check requires an end/duration, so there is no fallback). Dates are the **event's own local dates**
(in each sibling's `event_timezone`). Rules live in `apps/api/src/db/seriesTimeFields.ts`:
- An occurrence is listed under every local date from its start date to its end date (an end at exactly local
  midnight does not count the next day). Past days of an occurrence in progress stay listed.
- Occurrences longer than 14 local days are listed under their start date only (chips and date filters).
- Chips (`eventDate=today,tomorrow,this_weekend,…`) are local-date windows at the event's location; weeks start
  Monday. An occurrence is in a chip when its listed dates overlap the window and it has not ended.
- **Default listing** (`/events/search` and `/map/clusters` with no `eventDate` and no visitor date): an occurrence
  is shown if it has not ended and its local start date is today or later at the event's location. A multi-day
  event that started on an earlier local day is not in the default listing, but is under the chips, any date
  filter covering its days, and on host/city/series/event pages.
- A visitor-picked date range is sent as `from=YYYY-MM-DDT00:00:00.000Z` / `to=YYYY-MM-DDT23:59:59.999Z` and
  matched date for date against the local dates. Any other `from` is an instant ("now").
- `includeInProgress=true` (search only) switches the default listing to "not ended" (host page cards).
- Series docs carry `last_upcoming_end_ts` and `listed_until_ts` (filtered at query time, so an event leaves
  search the moment it ends) and `earliest_upcoming_ts` (sort key: the next occurrence starting today or later,
  else the running one).
- `scripts/refresh-date-buckets-cron.sh` (every 15 min: `1,16,31,46 * * * *`) moves dates, chips and card dates
  as local midnights pass and occurrences end.
- Alert e-mails and saved-search digests keep start-time semantics.

## Map Clusters Contract
- `GET /api/map/clusters` query params:
  - `bbox` (required): `west,south,east,north`
  - `zoom` (required): integer `0..20`
  - `from` (optional, ISO datetime, default now)
  - `to` (optional, ISO datetime, default now+90d)
  - `q` (optional text query against event title/slug)
  - filter parity with search:
    - `practiceCategoryId`, `practiceSubcategoryId`, `tags`, `languages`,
      `attendanceMode`, `organizerId`, `countryCode`, `city`, `hasGeo`
- Response is GeoJSON `FeatureCollection` with additive `truncated` flag:
  - cluster feature properties: `cluster: true`, `point_count`
  - leaf feature properties: `cluster: false`, `occurrence_id`, `event_slug`
  - `truncated: boolean` indicates server cap was hit before clustering.
- Server constraints:
  - only `published` occurrences
  - only rows with `geom`
  - server-side bbox filter
  - hard cap of `5000` rows before clustering
- Caching:
  - in-memory LRU TTL `30s`
  - key includes normalized filters + rounded bbox + zoom + date window

## Event Indexability (`seo`)
- `GET /api/events/:slug` returns `seo.indexable` and `seo.nextOccurrence` (`{ starts_at_utc, ends_at_utc }` of this event's own next not-yet-ended occurrence, or `null`).
- Both `seo.indexable` and `GET /api/seo/sitemap/events` use the shared `isEventIndexable()` predicate (`packages/shared/src/seo/indexability.ts`): published + public + an own occurrence that hasn't ended; for multi-sibling series, only siblings starting within 60 days plus the series' earliest upcoming sibling.
- The web page uses `seo.indexable` for robots (`noindex, follow` otherwise) and for whether Event JSON-LD is emitted. `lastmod` is `events.updated_at`.

## Event Search and Detail Payload Additions
- Public event payloads include importer transparency fields:
  - `isImported` (boolean)
  - `importSource` (string|null)
  - `externalUrl` (string|null)
  - `lastSyncedAt` (ISO timestamp|null)
- `GET /api/events/search` includes lightweight organizer refs on each hit:
  - `organizers: [{ id, name, avatarUrl, roles[] }]`

## Organizer Search Facets
- `GET /api/organizers/search` returns facets:
  - `roleKey`
  - `languages`
  - `tags`
  - `countryCode`
  - `city`
- Query params support CSV for multi-select:
  - `roleKey`
  - `languages`
  - `tags`
  - `countryCode`

## User Alerts (Skeleton)
- `POST /api/profile/alerts` payload:
  - `organizerId` (uuid, required)
  - `radiusKm` (int 1..500, optional, default 50)
  - `city` (string, optional)
  - `countryCode` (string, optional)
- `GET /api/profile/alerts` returns saved alert items for the authenticated user.
- `DELETE /api/profile/alerts/:id` removes a user-owned alert.
- `GET /api/admin/alerts/run-dry` returns dry-run matches for the next 30 days (admin-only).

## Date-Only Events (`dateOnly`)
- `dateOnly` (boolean) on `POST /api/events` and `PATCH /api/events/:id`. Omitted on create = `false`; omitted on
  PATCH = unchanged. Returned (camelCase only) by `GET /api/events/:slug` (`event.dateOnly`), POST/PATCH responses,
  `GET /api/admin/events/:id`, search hits (`hits[].event.dateOnly`), map clusters (`date_only`, `ends_at_utc` on
  leaf features), `GET /api/map/event-card` (`dateOnly`), map host card (`nextEventDateOnly`, `nextEventEndsAtUtc`),
  host page (`upcomingEvents[].dateOnly/endsAtUtc`, past-events `hits[].event.dateOnly`), city pages
  (`nextEvent.dateOnly`), series hubs (`upcoming[].dateOnly`), Manage lists (`dateOnly`), profile going/saved
  (`dateOnly`, `eventTimezone`).
- Meaning: start and end are calendar days in `eventTimezone`: start = first day 00:00 local, end = last day 23:59
  local, last day inclusive (an end at 00:00 of the next day reads the same).
- Display: dates only everywhere (one date for a one-day event, first to last day otherwise), no timezone label,
  and the same dates in "event timezone" and "your timezone" mode. Event JSON-LD `startDate`/`endDate` are plain
  dates (last day inclusive). "Add to calendar" makes an all-day entry (`DTSTART;VALUE=DATE` / exclusive `DTEND`).
  Helpers: `packages/shared/src/time/dateOnly.ts`, `packages/shared/src/calendar/ics.ts`.
- Sorting and filtering are unchanged (see "Upcoming and Event Dates"). The Manage form edits a date-only event's
  days with date inputs and keeps the flag; there is no form control to set it.

## Host Page Upcoming / Past
- Upcoming = not yet ended (an event in progress stays under upcoming until it ends); past = ended
  (`HOST_PAGE_UPCOMING_OCCURRENCE_SQL` / `HOST_PAGE_PAST_EVENT_SQL` in `organizerRepo.ts`). Host cards query search
  with `includeInProgress=true`.

## Host Upcoming Event Links (`GET /api/organizers/:slug`)
- `upcomingEvents: [{ slug, title, startsAtUtc, eventTimezone }]` — every indexable upcoming event page of the
  host (one per event, at its next occurrence; same `isEventIndexable` predicate and inputs as the sitemap),
  sorted by date, uncapped (the ecstatic-dance directory host has 600+). The host page renders the ones not shown as cards as compact links, so each one is
  linked in the server-rendered HTML.

## Host Indexability (`seo`, thin-host policy)

- `GET /api/organizers/:slug` returns `seo: { indexable: boolean }`; the host page renders `noindex, follow` when it is `false`.
- Both `seo.indexable` and `GET /api/seo/sitemap/hosts` use the shared `isHostIndexable()` predicate (`packages/shared/src/seo/hostIndexability.ts`). A published host is indexed only when it has an upcoming published + public event, its page lists a past **published** event (the page's own past list, `HOST_PAGE_PAST_EVENT_SQL`, minus cancelled events), or its bio has at least 300 characters of prose (`hostProseBioText()`: the bio the page shows, without the importer's source-links footer, URLs, e-mail addresses, label-only lines and `[…]` marks). Directory-source hosts are never indexed.
- The page stays 200 and becomes indexable again by itself when an event is added or a bio is written.
- A directory-source host (`isDirectorySource`, below) is never indexable, whatever its activity or bio.

## Directory-Source Hosts (`isDirectorySource`)
- `organizers.is_directory_source` (boolean, default `false`, migration 066) marks a host that stands for a listing site the importer scrapes (e.g. slug `ecstatic-dance`, the ecstaticdance.org directory), not a real organizer. Set for `ecstatic-dance` by the migration.
- `GET /api/organizers/:slug` and `GET /api/admin/organizers/:id` return `organizer.isDirectorySource`; `GET /api/events/:slug` returns `isDirectorySource` on each `organizers[]` item.
- `POST /api/organizers` and `PATCH /api/organizers/:id` accept `isDirectorySource` from admins only (others get 403). `POST /api/admin/organizers/upsert-external` (importer) does not accept it, so syncs never reset it.
- Effect on the web: event `<title>`, og:title, meta description lead and JSON-LD `organizer`/`performer` skip flagged hosts (a real co-host is used if there is one; no substitute name). The host page is `noindex, follow` without JSON-LD and is left out of `sitemap-hosts.xml`; its event links stay.
- Separately, for every host: the event `<title>` leaves out "with {host}" when the event title already contains the host name (case, accents and punctuation ignored).

## City Pages (`/events/in/<country>/<city>`, Proposal B)

- `cities(country_code, slug, display_name, approved, below_min_since)` + `city_aliases(country_code, alias_key → city_slug)` (migration 064). Only owner-approved cities exist; seeded with `apps/api/src/scripts/seedCities.ts` (dry run writes a review CSV; `--apply --csv=` inserts the approved rows and every spelling).
- Events keep their raw city. A page collects every raw `(country, city)` whose `cityKey()` (case/diacritics/punctuation folded) maps to the slug through `city_aliases` (exonyms, merged districts) or directly; occurrences more than 100 km from the city's median point are dropped (same-name cities, wrong countries).
- Payload: `city { countryCode, slug, name }`, `series[]` (one row per series: `title`, `nextEvent { slug, startsAtUtc, endsAtUtc, eventTimezone }`, `upcomingCount`, `cadence`, `venue`, `practice`, `hosts[]`, `hubSlug`), `hosts[]`, `practices[]`, `stats`, `seo { indexable, lastmod }`. In-person + hybrid, published + public, upcoming only.
- Indexable while approved, until the city has spent 30 days below 3 distinct upcoming series (`below_min_since`, set by the nightly occurrences refresh). The page stays 200.
- `GET /api/events/:slug` adds `cityPage: { path, name } | null`; the event page links the city name there.

## Series Hubs (`/series/<slug>`, Proposal A1)

- `series_slugs(slug, series_id, is_current)` (migration 065). Initial slugs from `apps/api/src/scripts/backfillSeriesSlugs.ts` (dry run first); afterwards the nightly occurrences refresh assigns slugs to newly qualifying series. Qualifying: multi-sibling, public, ≥ 2 upcoming dates. Slugs come from the event slug generator (title + city, + surname, number last). A dead series re-keyed upstream (same title + first host + city) hands its slug to the new series.
- Payload: `hub { slug, title, venue, city, countryCode, practice, cadence, eventTimezone, description }`, `hosts[]`, `upcoming[] { slug, title, startsAtUtc, endsAtUtc, eventTimezone }`, `cityPage`, `seo { indexable (≥ 2 upcoming), lastmod }`. A non-current slug returns `{ redirectTo }` (the page answers 308).
- No Event JSON-LD on hubs. `GET /api/events/:slug` adds `series.hubSlug`; `GET /api/organizers/:slug` adds `seriesHubs: [{ slug, title }]`. No redirects from past occurrences (that is Proposal A2, not approved).

## Host Entity Type (`entityType`)
- `organizers.entity_type` is `person` (default) or `organization`.
- `POST`/`PATCH /api/organizers` accept optional `entityType`; omitted on `PATCH` leaves it unchanged.
  `POST /api/admin/organizers/upsert-external` never sends it, so importer syncs keep an editor's choice.
- Returned as camelCase `entityType` by `GET /api/organizers/:slug`, `GET /api/organizers/search` items and
  `GET /api/admin/organizers/:id`.
- The public host page emits schema.org `Person` or `Organization` JSON-LD from it.

## Event Slugs (new events)
- Existing slugs never change automatically.
- `POST /api/events` builds the slug from the title (transliterated with any-ascii) + the city of `locationId`,
  then adds the first organizer's surname if taken, and a numeric suffix only as a last resort
  (`emerging-waves-den-haag`, `emerging-waves-den-haag-freitas`, `…-freitas-2`).
- Placeholder titles (`TBD`, `TBA`, `Untitled`, …) or titles with nothing usable after transliteration use
  city + organizer instead. No `item-NNN` slugs.
- Every slug change is recorded in `event_slug_history` by a DB trigger; `GET /api/events/:slug/redirect`
  resolves an old slug and the web event page answers with a permanent redirect (308).
  New slugs never reuse a slug that is in the history table.

## Host Slug Uniqueness (`POST`/`PATCH /api/organizers`)
- `organizers.slug` is unique. When `slug` is omitted on create the server
  generates a free one; when the client supplies it, the value is used verbatim.
- A supplied slug that is already taken returns `409` with:
  - `error: "slug_taken"`
  - `slug` — the rejected value
  - `existingHost` — `{ id, name, slug, status }` of the host holding it, or
    `null` if it could not be resolved. Includes draft/archived hosts, so the
    caller can be pointed at a record that is invisible in public search.

## Host Merges (`host_slug_redirects`)
- Duplicate and junk hosts are cleaned up with the API script
  `node dist/scripts/mergeHosts.js --into <slug> [--merge a,b] [--remove c,d] [--apply]`
  (dry run unless `--apply`; prints every event link and related row first).
- `--merge`: event links and follows move to `--into`, the host is deleted, and
  `host_slug_redirects` maps its slug to `--into`. `/hosts/<old>` then answers a
  permanent redirect (Next.js `permanentRedirect`, HTTP 308) to `/hosts/<into>`.
- `--remove`: event links move to `--into`, the host is deleted, no redirect —
  `/hosts/<old>` is a plain 404.
- The `--into` host row is never modified; event rows, slugs and URLs never change.
  A redirect is ignored while a live host uses that slug, and is dropped if the
  target host is deleted. Each source host gets a `host.merge`/`host.delete`
  activity-log row (actor `script:mergeHosts`).

## Event Import Idempotency (Single/Recurring Event Create/Patch)
- `POST /api/events` accepts optional `externalSource` and `externalId` (`string|null`, max 255 each).
- `PATCH /api/events/:id` accepts optional `externalSource` and `externalId` with same constraints.
- Pair rule:
  - if one is provided, both must be provided
  - patch clear is allowed only with both set to `null`
- Server-enforced uniqueness:
  - unique pair `(external_source, external_id)` is enforced when both are non-null
  - duplicate create/update pair returns `409` with:
    - `error: "external_ref_conflict"`
    - `externalSource`
    - `externalId`
- `descriptionJson.importMeta` is optional and audit-only, not idempotency enforcement.

## Series Grouping (`seriesId`)
- `POST /api/events` and `PATCH /api/events/:id` accept optional `seriesId` (`uuid|null`).
- Purpose: collapse sibling events that belong to the same recurring source
  series (e.g. an imported weekly class parsed into N rows) into a single
  card/pin in search and map results.
- Stability: the value **must be stable across re-publishes** and identical for
  all siblings in a detected series. Recommended: UUID v5 with a fixed
  namespace and input `${source}:${sourceSeriesKey}`.
- Default: if omitted on create, server sets `series_id = event.id` so every
  event is always a member of some series (of one).
- PATCH behavior: omit the field to preserve the stored value; providing
  `seriesId` overwrites it.
- The field is echoed back in event responses (`series_id` / `seriesId` on
  admin detail endpoints).
- Grouping behavior (Meilisearch `distinctAttribute`, map pin dedup) is gated
  by the server env flag `EVENTS_SERIES_GROUPING_ENABLED` (default `false`).
  The schema and storage ship unconditionally so importers can start sending
  `seriesId` before the UX is turned on.

## Duplicate Event (Manage)
- `GET /api/admin/events/:id/duplicate` (editor; same access rule as editing the
  source: owner, explicit event user, linked host manager, or admin; else `403`,
  missing `404`). Read-only prefill: the `GET /api/admin/events/:id` shape with
  `id`, `slug`, `status` (`draft`), import fields, `seriesId`,
  `descriptionJson.importMeta` and the recurrence bounds (`UNTIL`, `COUNT`,
  `EXDATE`) cleared, plus
  `duplicate: { sourceEventId, sourceSlug, sourceTitle, canJoinSeries }`.
  `canJoinSeries` is false for imported/detached sources.
- `POST /api/events` accepts optional
  `duplicateOf: { sourceEventId: uuid, joinSeries?: boolean (default false) }`:
  - the source edit check runs again (`403`/`404`); service accounts get `400`
  - `externalSource`, `externalId`, `isImported`, `importSource` and `seriesId`
    from the body are ignored; the copy joins `source.series_id` only when
    `joinSeries` and the source is manual, otherwise it starts a new series
  - if `locationId` is the source's venue, the venue row is cloned so the copy
    never shares (and can never move) the source's location
  - the activity log gets `event.duplicate` with
    `metadata: { sourceEventId, sourceSlug, sourceTitle, joinedSeries }`
  - everything else is a normal create: new owner, `draft`, fresh slug, no
    RSVPs/saves/comments/reports. Not accepted on `PATCH`.

## Event Cover Image (Phase 1)
- Storage field remains `events.cover_image_path` (nullable text).
- `POST /api/events` and `PATCH /api/events/:id` accept:
  - `coverImageUrl` (`string|null`, optional): absolute `http/https` URL only, max length `2048`.
  - `coverImagePath` (`string|null`, optional): legacy/backward-compatible alias.
- If both `coverImageUrl` and `coverImagePath` are provided and non-null, they must match.
- Public responses include `coverImageUrl` (nullable):
  - `GET /api/events/search` at `hits[].event.coverImageUrl`
  - `GET /api/events/:slug` at `event.coverImageUrl`
- External image hosts must allow direct cross-origin browser loading.
