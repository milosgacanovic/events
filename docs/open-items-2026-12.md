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
