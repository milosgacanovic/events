import { Pool } from "pg";

import { config } from "../config";
import { refreshEventSeries } from "../db/seriesRepo";
import { seriesTimeFieldsCtes } from "../db/seriesTimeFields";
import { MeilisearchService } from "../services/meiliService";

/**
 * 15-minute cron: keeps the time-derived fields of `event_series` (and the
 * Meili `event_series` index) in step with the wall clock. Three sweeps:
 *
 *  1. Time fields: recompute upcoming_dates, event_date_buckets, the card
 *     occurrence, last end and listing window for every series with the
 *     shared SQL (seriesTimeFields.ts) and fully re-project (canonical
 *     sibling, location, ...) + push to Meili every series where any of them
 *     changed: an occurrence ended, or a local midnight moved "today".
 *     Runs at :01/:16/:31/:46 so half- and quarter-hour zones are covered.
 *
 *  2. Meili ended-stale: docs whose `last_upcoming_end_ts < now()` (the doc
 *     still claims an upcoming occurrence that has ended). Push DB state.
 *
 *  3. Meili missing/null: DB-fresh public series whose Meili doc is missing
 *     or has no `last_upcoming_end_ts`.
 *
 * Search itself does not depend on this job to drop ended events (it filters
 * on the end times at query time); the job moves dates, chips and card dates.
 *
 * Usage (inside the API container):
 *   node /app/apps/api/dist/scripts/refreshDateBuckets.js
 */
async function main() {
  const pool = new Pool({ connectionString: config.DATABASE_URL });
  const meiliService = new MeilisearchService(config.MEILI_URL, config.MEILI_MASTER_KEY);

  try {
    // ────────────────────────────────────────────────────────────────────
    // Sweep 1: series whose stored time fields differ from what the clock
    // says now. Re-project + sync to Meili.
    // ────────────────────────────────────────────────────────────────────
    const { rows: changed } = await pool.query<{ series_id: string }>(`
      with ${seriesTimeFieldsCtes("true")}
      select es.series_id
      from event_series es
      left join time_fields tf on tf.series_id = es.series_id
      where (
          es.upcoming_dates, es.event_date_buckets, es.earliest_upcoming_ts,
          es.earliest_upcoming_end_ts, es.last_upcoming_end_ts, es.listed_until_ts,
          es.upcoming_count
        ) is distinct from (
          coalesce(tf.upcoming_dates, '{}'), coalesce(tf.event_date_buckets, '{}'),
          tf.earliest_upcoming_ts, tf.earliest_upcoming_end_ts, tf.last_upcoming_end_ts,
          tf.listed_until_ts, coalesce(tf.upcoming_count, 0)
        )
    `);
    // eslint-disable-next-line no-console
    console.log(`[time-fields] ${changed.length} series with changed time fields`);
    let dbRefreshed = 0;
    for (const { series_id } of changed) {
      try {
        const survived = await refreshEventSeries(pool, series_id);
        if (survived) {
          await meiliService.upsertSeriesDoc(pool, series_id);
          dbRefreshed++;
        } else {
          await meiliService.deleteSeriesDoc(series_id);
        }
      } catch (err) {
        // eslint-disable-next-line no-console
        console.error(`  refreshEventSeries failed for ${series_id}:`, err);
      }
    }
    // eslint-disable-next-line no-console
    console.log(`[time-fields] re-projected ${dbRefreshed}/${changed.length}`);

    // ────────────────────────────────────────────────────────────────────
    // Sweep 2: Meili docs whose last_upcoming_end_ts < now(). Push DB
    // state to Meili. Skip series we just refreshed in Sweep 1 — those
    // are already fresh in Meili.
    // ────────────────────────────────────────────────────────────────────
    const justRefreshed = new Set(changed.map((r) => r.series_id));
    const nowMs = Date.now();
    const meiliStaleIds: string[] = [];
    {
      const limit = 1000;
      let offset = 0;
      // Pull stale Meili docs in pages until we've drained the result set.
      // We only need their series_id (Meili docs use series_id as primary key
      // surfaced as `id` on the doc — we read `series_id` to match what
      // upsertSeriesDoc accepts).
      // eslint-disable-next-line no-constant-condition
      while (true) {
        const { hits } = await meiliService.searchSeries({
          filter: [`last_upcoming_end_ts < ${nowMs}`],
          limit,
          offset,
          attributesToRetrieve: ["series_id"],
        });
        for (const hit of hits) {
          const sid = (hit as unknown as { series_id?: string }).series_id;
          if (sid && !justRefreshed.has(sid)) meiliStaleIds.push(sid);
        }
        if (hits.length < limit) break;
        offset += limit;
        if (offset >= 50000) break; // hard safety bound
      }
    }
    // eslint-disable-next-line no-console
    console.log(`[stale-meili] ${meiliStaleIds.length} additional Meili docs to re-sync`);
    let meiliPushed = 0;
    for (const sid of meiliStaleIds) {
      try {
        await meiliService.upsertSeriesDoc(pool, sid);
        meiliPushed++;
      } catch (err) {
        // eslint-disable-next-line no-console
        console.error(`  upsertSeriesDoc failed for ${sid}:`, err);
      }
    }
    // eslint-disable-next-line no-console
    console.log(`[stale-meili] pushed ${meiliPushed}/${meiliStaleIds.length}`);

    // ────────────────────────────────────────────────────────────────────
    // Sweep 3: DB-fresh series missing or null in Meili. Catches series
    // whose DB row is correct but Meili lacks the doc entirely (e.g., a
    // past sync failure) or has a null last_upcoming_end_ts. Sweep 2 only
    // catches docs with `< now` — null and missing slip through.
    // ────────────────────────────────────────────────────────────────────
    const dbFreshIds = (await pool.query<{ series_id: string }>(`
      select series_id
      from event_series
      where last_upcoming_end_ts > now()
        and visibility = 'public'
    `)).rows.map((r) => r.series_id);

    const meiliFreshIds = new Set<string>();
    {
      const limit = 1000;
      let offset = 0;
      // eslint-disable-next-line no-constant-condition
      while (true) {
        const { hits } = await meiliService.searchSeries({
          filter: [`last_upcoming_end_ts > ${nowMs}`, "visibility = public"],
          limit,
          offset,
          attributesToRetrieve: ["series_id"],
        });
        for (const hit of hits) {
          const sid = (hit as unknown as { series_id?: string }).series_id;
          if (sid) meiliFreshIds.add(sid);
        }
        if (hits.length < limit) break;
        offset += limit;
        if (offset >= 50000) break;
      }
    }

    const missingInMeili = dbFreshIds.filter((sid) => !meiliFreshIds.has(sid));
    // eslint-disable-next-line no-console
    console.log(`[missing-meili] ${missingInMeili.length} DB-fresh series missing or null in Meili`);
    let missingPushed = 0;
    for (const sid of missingInMeili) {
      try {
        await meiliService.upsertSeriesDoc(pool, sid);
        missingPushed++;
      } catch (err) {
        // eslint-disable-next-line no-console
        console.error(`  upsertSeriesDoc failed for ${sid}:`, err);
      }
    }
    // eslint-disable-next-line no-console
    console.log(`[missing-meili] pushed ${missingPushed}/${missingInMeili.length}`);

    // eslint-disable-next-line no-console
    console.log("Done.");
  } finally {
    await pool.end();
  }
}

main().catch((error) => {
  // eslint-disable-next-line no-console
  console.error(error);
  process.exit(1);
});
