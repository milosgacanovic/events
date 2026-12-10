#!/usr/bin/env bash
# Daily SEO audit (SEO round 3): samples event URLs from the live sitemaps and
# checks robots/canonical/JSON-LD/titles/descriptions/images, and that host
# pages link back to their events (scripts/seo_audit.py).
# Then the hydration regression test (apps/web/e2e/hydration.spec.ts): loads
# event/host/city/series pages under unusual timezones/locales and a stored
# "Your time" preference and fails on React hydration errors (#418/#423/#425).
#
# A failing check is rechecked after 12 minutes (seo_audit.py --recheck-delay):
# failures that clear (URL left the sitemap, or the page now passes) are logged
# as [TRANSIENT] and do not fail the run. Only confirmed failures fail it.
#
# Every run is logged. A confirmed failure sends a Telegram alert (with the
# failing URLs) through the same dr-admin bot as the drift monitor; passing runs
# stay silent. A URL that is transient on 2+ days in a week gets one silent
# (low-priority) Telegram note. The run is
# counted in the daily report's cron section (/usr/local/sbin/daily-report-collect.py),
# which matches the final "seo-audit finished — exit N" line.
#
# Schedule via host crontab:
#   30 4 * * * /opt/events/scripts/seo-audit-cron.sh >> /var/log/dr-events-seo-audit.log 2>&1
#
# Test-only overrides (unset in cron):
#   SEO_AUDIT_ARGS             extra seo_audit.py args, e.g. "--base http://127.0.0.1:18800 --recheck-delay 3 --state-dir /tmp/x"
#   SEO_AUDIT_SKIP_HYDRATION=1 skip the Playwright hydration test
#   SEO_AUDIT_ENV_FILE         file with TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID (default /opt/events/.env)
set -uo pipefail

cd /opt/events

# cron's PATH only has the old system node (/usr/bin, too old for
# Playwright); put the newest nvm node first.
NODE_BIN="$(ls -d /root/.nvm/versions/node/*/bin 2>/dev/null | sort -V | tail -1)"
[ -n "$NODE_BIN" ] && export PATH="$NODE_BIN:$PATH"

printf '[%s] seo-audit starting\n' "$(date -u +%FT%TZ)"

# 12-minute recheck wait + two audit passes fit well inside 30 minutes.
# shellcheck disable=SC2086
out=$(timeout 1800 python3 scripts/seo_audit.py --sample 60 ${SEO_AUDIT_ARGS:-} 2>&1)
status=$?
printf '%s\n' "$out"

if [ -n "${SEO_AUDIT_SKIP_HYDRATION:-}" ]; then
  hyd_out=""; hyd_status=0
  printf '[%s] hydration test skipped (SEO_AUDIT_SKIP_HYDRATION)\n' "$(date -u +%FT%TZ)"
else
  printf '[%s] hydration test starting\n' "$(date -u +%FT%TZ)"
  hyd_out=$(NO_COLOR=1 CI=1 timeout 900 npx --no-install playwright test apps/web/e2e/hydration.spec.ts --reporter=line 2>&1)
  hyd_status=$?
  printf '%s\n' "$hyd_out" | tail -40
  printf '[%s] hydration test exit %s\n' "$(date -u +%FT%TZ)" "$hyd_status"
fi
if [ "$hyd_status" -ne 0 ] && [ "$status" -eq 0 ]; then
  status=2
fi

ENV_FILE="${SEO_AUDIT_ENV_FILE:-/opt/events/.env}"
TELEGRAM_BOT_TOKEN=""; chat_id=""
if [ -r "$ENV_FILE" ]; then
  # Don't `source` the .env (unquoted shell metachars); pluck the two values.
  TELEGRAM_BOT_TOKEN=$(grep -E '^TELEGRAM_BOT_TOKEN=' "$ENV_FILE" | head -1 | cut -d= -f2-)
  chat_id=$(grep -E '^TELEGRAM_CHAT_ID=' "$ENV_FILE" | head -1 | cut -d= -f2-)
fi

# telegram <text> [silent]: silent=1 sends without a notification sound (low priority).
telegram() {
  if [ -z "$TELEGRAM_BOT_TOKEN" ] || [ -z "$chat_id" ]; then
    printf '[%s] seo-audit telegram skipped: no credentials in %s\n' "$(date -u +%FT%TZ)" "$ENV_FILE"
    return
  fi
  local text="$1"
  # Mark manual test runs so they can't be mistaken for a real failure.
  [ -n "${SEO_AUDIT_ARGS:-}" ] && text="🧪 TEST RUN (${SEO_AUDIT_ARGS}) — ignore
${text}"
  if curl -fsS --max-time 30 -o /dev/null -X POST \
      "https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage" \
      --data-urlencode "chat_id=${chat_id}" \
      --data-urlencode "text=${text}" \
      --data-urlencode "disable_notification=$([ "${2:-}" = 1 ] && echo true || echo false)"; then
    printf '[%s] seo-audit telegram sent (%s)\n' "$(date -u +%FT%TZ)" "$([ "${2:-}" = 1 ] && echo low-priority || echo alert)"
  else
    printf '[%s] seo-audit telegram alert failed (curl exit non-zero)\n' "$(date -u +%FT%TZ)"
  fi
}

if [ "$status" -ne 0 ]; then
  # [FAIL] lines plus the 6-space-indented "<url> — <reason>" line under each.
  fails=$(printf '%s\n' "$out" | grep -E '\[FAIL\]|^\s{6}' | head -20)
  if [ "$hyd_status" -ne 0 ]; then
    hyd_fails=$(printf '%s\n' "$hyd_out" | grep -E 'hydration error\(s\)|failed|Error:' | head -6)
    fails=$(printf '%s\nHydration test (exit %s):\n%s' "$fails" "$hyd_status" "${hyd_fails:-see log}")
  fi
  [ -n "$fails" ] || fails=$(printf '%s\n' "$out" | tail -3)
  telegram "$(printf '🟡 events SEO audit failed (exit %s), confirmed after a 12-minute recheck\n\n%s\n\nLog: /var/log/dr-events-seo-audit.log' "$status" "$fails")"
fi

repeats=$(printf '%s\n' "$out" | grep -F '[REPEAT]' | sed -E 's/^ *\[REPEAT\] //' | head -10)
if [ -n "$repeats" ]; then
  telegram "$(printf '🔵 events SEO audit: same URL transient on 2+ days this week (run did not fail)\n\n%s\n\nLog: /var/log/dr-events-seo-audit.log' "$repeats")" 1
fi

printf '[%s] seo-audit finished — exit %s\n' "$(date -u +%FT%TZ)" "$status"
exit "$status"
