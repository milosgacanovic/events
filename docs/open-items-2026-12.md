# Open items — site side (paused 2026-12-18)

State at pause: blue is live (commits up to the e-mail/date fixes, deployed
2026-12-17 22:37 UTC, all after-deploy checks passed); green is stopped and kept
as the rollback target.

1. **Date tables for all 35 languages — do this first.** Format dates from tables
   generated from the server's ICU data (as `apps/web/lib/fixedLocaleDates.ts`
   already does for is/ka/zu) instead of each browser's own data. Firefox and
   WebKit differ from the server today: ranges in cs/sk/fi/ja/zh, Finnish single
   dates, Dutch "dec.", an Arabic comma in ranges, da/tr weekdays, and Thai and
   Vietnamese weekday names in every browser. Visible when a list re-renders in
   the browser (filter, load more, "Your time") and on map/profile/Manage.
   Together with: **numbers and language/country names** formatted in the
   browser (`{count, number}` in messages, `toLocaleString(locale)` counts,
   `Intl.DisplayNames`), which come out in English in browsers without the
   locale's data (Playwright Chromium for is/ka/zu; hence those hydration
   variants run in Firefox).
2. ~~Restart policy for Meili and Postgres~~ — done 2026-12-18:
   `restart: unless-stopped` live and in `deploy/docker/docker-compose.base.yml`.
3. **Lighter Meili update after importer runs.** Each importer call to
   `POST /admin/events/reindex` does a full shadow rebuild (+0.4–0.5 GiB for 1–2
   min; peak 1.71 GiB of the 2 GiB cap). Update only changed events instead and
   keep the 03:30 full rebuild as the nightly safety net. Keep the cap at 2 GiB.
4. **Alert e-mails are English only**, with US dates and a 12-hour clock. Only the
   date-only display was changed (no time for date-only events).
5. **`release:gate` Meili comparison fails** on old differences between the
   database and Meili. Pre-existing, unrelated to the 2026-12 work.
6. **Server swap: 3 of 4 GB in use** (2026-12-18, 7.9 GB RAM). The host is
   memory-pressured; look at what is swapped out before raising any container
   cap.
7. **Unpublish answered 502 after ~60 s** (seen 2026-12-23, not fixed). Two
   unpublish clicks by one host (Giorgi Risse): `POST
   /api/events/8a7f82be-d1ac-4030-b363-0501cdaf7b6a/unpublish` started 12:28:07
   UTC and `POST /api/events/9cdc038d-312b-4790-bf81-92dc73e4f0fc/unpublish`
   started 12:28:12, both logged with 502 at about 12:29:08 in
   `/var/log/apache2/events.danceresource.org-access.log` (Apache gave up on
   the upstream). The API still finished both: `event.unpublish` for both is in
   `activity_log` at 12:29:56, about 110 s after the clicks. Meanwhile the host
   had archived both from the edit form (PATCH at 12:28:28 and 12:28:43, both
   200). The importer was syncing at the same time (12:26–12:27, its even-hour
   window). Look at what unpublish waits on (Meili delete / series sync) while
   an importer reindex runs, and at the Apache proxy timeout.
8. **City-in-title check misses translated city names** (noted 2026-12-24, not
   fixed). The automatic slug leaves out the city when the title already names
   it (`titleNamesCity` in `apps/api/src/utils/eventSlug.ts`), but it only
   compares spellings of the stored city (split on `/ , ( -`, ä/ae folded). A
   title with "Milano" and city "Milan" still gets `…-milano-…-milan`. Would
   need exonyms per city (e.g. from the geocoder's alternate names).
9. **Importer: moving a single event in place when its date changes** (parked
   importer item). Since 2026-12-24, slug clashes are resolved with the event's
   start date (`…-city-2027-02-04`) before the host surname, which covers most
   imported weekly series. If the importer later moves an existing event to a
   new date instead of creating a new one, its link keeps the old date (slugs
   are frozen after first publish). Decide then whether to give it a new slug
   with a redirect from the old one (`event_slug_history`), or keep it.
10. **28 drafts and archived events have no event format** (noted 2026-12-29).
   25 drafts and 3 archived events, all created by hand on the site between
   2026-03-30 and 2026-05-20; most have test names. No published event lacks a
   format. The `release:gate` integrity check counts every status, so it fails
   on them (`null_event_format: 28`). List:
   `select id, status, slug from events where event_format_id is null`.
11. **Page opened from an old browser copy shows old events** (noted 2026-12-30,
   decide in January). `/hosts/edina-miskei` showed no upcoming events at 12:46
   UTC because, by the server logs, the browser reopened a copy of the page from
   the evening before; a refresh fixed it. The page does not re-check the
   upcoming list the server put in the HTML (`OrganizerDetailClient.tsx`). Event
   pages can show an old copy the same way; the main list was not tested. Fix:
   put the render time in the page and refetch the events when the copy is older
   than about 5 minutes. Not caused by index rebuilds: 1,838 index queries
   through both swaps of the 14:00 run on 2026-12-30 never came back empty.
12. **Host-created events against imported copies** (noted 2026-12-30, decide in
   January). Nothing compares the two, so a host who adds a workshop we also
   import gets it listed twice (Edina Miskei, 23 Jan 2027). Options: (a) the
   host's event wins and the importer hides its copy, released if the host's
   event goes away (recommended); (b) a per-host switch to turn importing off;
   (c) the host overrides fields on the imported event. Related:
   `detached_from_import` is set when someone edits an imported event, but the
   importer's next update still overwrites the edit. Details and importer side:
   `/opt/dr-events-importer/docs/STATE-2026-12-18.md`, parked list item 13.
