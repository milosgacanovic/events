#!/usr/bin/env bash
# 15-minute cron wrapper for the time-derived fields of event_series
# (event-local dates, date chips, listing window; see seriesTimeFields.ts).
#
# The date chips (today, tomorrow, this weekend, ...) are computed at each
# event's location, so they move at every local midnight (whole, half and
# quarter hours), and a series' dates move when an occurrence ends. Search
# drops ended events at query time on its own; this job keeps dates, chips
# and card dates current.
#
# The script runs in the currently-active API container and pushes to Meili
# only the series whose time fields actually changed.
#
# Schedule via host crontab:
#   1,16,31,46 * * * * /opt/events/scripts/refresh-date-buckets-cron.sh >> /var/log/dr-events-date-buckets.log 2>&1
set -euo pipefail

cd /opt/events

COLOR="$(bash scripts/bg-active-color.sh)"
CONTAINER="dr_events_api_${COLOR}"

printf '[%s] refreshDateBuckets starting on %s\n' "$(date -u +%FT%TZ)" "$CONTAINER"
docker exec --workdir /app/apps/api "$CONTAINER" node dist/scripts/refreshDateBuckets.js
printf '[%s] refreshDateBuckets finished\n' "$(date -u +%FT%TZ)"
