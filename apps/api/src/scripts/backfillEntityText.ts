import { MeiliSearch } from "meilisearch";
import { Pool } from "pg";

import { decodeEntityText } from "@dr-events/shared";

import { config } from "../config";
import { MeilisearchService, SERIES_INDEX } from "../services/meiliService";

/**
 * One-shot cleanup: decode HTML entities left in stored plain text.
 *
 * Some importer sources sent titles and venue text still HTML-encoded, so
 * pages showed "Musik &amp; Tanz", "Studio de l&#039;ADC", "Gda&#324;sk".
 * The importer now decodes before publishing (importer e46cb59; titles
 * earlier), and upcoming events were republished on 2026-12-08. This fixes
 * what's left in place: mostly past events, which the importer no longer
 * republishes.
 *
 * Fields: events.title (any status), event_series.title, and
 * locations.label / formatted_address / city. Slugs are NOT touched (no URL
 * changes; "-andamp-" slugs stay).
 *
 * After --apply, the search index is refreshed for the changed events
 * (occurrence docs carry the title) and for changed series that are already
 * in the series index. Location text isn't in the search index.
 *
 * Usage (inside the API container):
 *   node /app/apps/api/dist/scripts/backfillEntityText.js           # dry run
 *   node /app/apps/api/dist/scripts/backfillEntityText.js --apply
 */

const ENTITY_SQL = "&(#[0-9]+|#x[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);";

type Change = { table: string; id: string; field: string; before: string; after: string; note?: string };

function changesFor<T extends object>(table: string, id: string, row: T, fields: Array<keyof T & string>, note?: string): Change[] {
  const out: Change[] = [];
  for (const field of fields) {
    const before = row[field];
    if (typeof before !== "string" || !before) continue;
    const after = decodeEntityText(before);
    if (after !== before) out.push({ table, id, field, before, after, note });
  }
  return out;
}

function clip(s: string, n = 110): string {
  const at = Math.max(0, s.indexOf("&") - 30);
  const part = s.slice(at, at + n);
  return (at > 0 ? "…" : "") + part + (at + n < s.length ? "…" : "");
}

async function main() {
  const apply = process.argv.includes("--apply");
  const pool = new Pool({ connectionString: config.DATABASE_URL });

  try {
    const events = await pool.query<{ id: string; slug: string; status: string; title: string; series_id: string | null; upcoming: boolean }>(
      `select e.id, e.slug, e.status, e.title, e.series_id,
              exists (select 1 from event_occurrences o where o.event_id = e.id and o.starts_at_utc > now()) as upcoming
         from events e
        where e.title ~ $1
        order by e.status, e.slug`,
      [ENTITY_SQL],
    );
    const series = await pool.query<{ series_id: string; slug: string; title: string }>(
      `select series_id, slug, title from event_series where title ~ $1 order by slug`,
      [ENTITY_SQL],
    );
    const locations = await pool.query<{
      id: string; label: string | null; formatted_address: string; city: string | null;
      published: number; upcoming: number;
    }>(
      `select l.id, l.label, l.formatted_address, l.city,
              count(e.id) filter (where e.status = 'published')::int as published,
              count(e.id) filter (where e.status = 'published' and exists (
                select 1 from event_occurrences o where o.event_id = e.id and o.starts_at_utc > now()))::int as upcoming
         from locations l
         left join event_locations el on el.location_id = l.id
         left join events e on e.id = el.event_id
        where l.label ~ $1 or l.formatted_address ~ $1 or l.city ~ $1
        group by l.id
        order by published desc, l.formatted_address`,
      [ENTITY_SQL],
    );

    const changes: Change[] = [
      ...events.rows.flatMap((r) =>
        changesFor("events", r.id, r, ["title"], `${r.status}${r.upcoming ? ", upcoming" : ""} /events/${r.slug}`)),
      ...series.rows.flatMap((r) => changesFor("event_series", r.series_id, r, ["title"], `series ${r.slug}`)),
      ...locations.rows.flatMap((r) =>
        changesFor("locations", r.id, r, ["label", "formatted_address", "city"],
          `used by ${r.published} published event(s), ${r.upcoming} upcoming`)),
    ];

    const eventsUsingLocations = locations.rows.reduce((n, r) => n + r.published, 0);
    console.log(`Mode: ${apply ? "APPLY" : "DRY-RUN"}`);
    console.log(`events.title:            ${events.rows.length} rows (${events.rows.filter((r) => r.status === "published").length} published, ${events.rows.filter((r) => r.upcoming).length} upcoming)`);
    console.log(`event_series.title:      ${series.rows.length} rows`);
    console.log(`locations (label/address/city): ${locations.rows.length} rows, used by ${eventsUsingLocations} published events`);
    console.log(`Field changes: ${changes.length}\n`);

    let lastTable = "";
    for (const c of changes) {
      if (c.table !== lastTable) {
        console.log(`-- ${c.table}`);
        lastTable = c.table;
      }
      console.log(`  ${c.field.padEnd(17)} ${clip(c.before)}\n  ${"→".padStart(17)} ${clip(c.after)}${c.note ? `\n  ${"".padEnd(17)} (${c.note})` : ""}`);
    }

    const leftovers = changes.filter((c) => /&(#\d+|#x[0-9a-f]+|[a-z][a-z0-9]*);/i.test(c.after));
    if (leftovers.length) {
      console.log(`\nWARNING: ${leftovers.length} value(s) still contain an entity after decoding (unknown name?):`);
      for (const c of leftovers) console.log(`  ${c.table}.${c.field} ${c.id}: ${clip(c.after)}`);
    }

    if (!apply) {
      console.log("\nDry run — nothing written. Re-run with --apply to write these changes.");
      return;
    }

    const client = await pool.connect();
    try {
      await client.query("begin");
      for (const c of changes) {
        const key = c.table === "event_series" ? "series_id" : "id";
        // c.table / c.field come from the fixed lists above, never from data.
        await client.query(`update ${c.table} set ${c.field} = $1 where ${key} = $2 and ${c.field} = $3`, [c.after, c.id, c.before]);
      }
      await client.query("commit");
    } catch (err) {
      await client.query("rollback");
      throw err;
    } finally {
      client.release();
    }
    console.log(`\nWrote ${changes.length} field changes.`);

    // Search index: occurrence docs carry the event title; series docs carry
    // the series title. Only touch series docs that are already indexed.
    const meiliService = new MeilisearchService(config.MEILI_URL, config.MEILI_MASTER_KEY);
    const meili = new MeiliSearch({ host: config.MEILI_URL, apiKey: config.MEILI_MASTER_KEY });
    const changedEventIds = [...new Set(changes.filter((c) => c.table === "events").map((c) => c.id))];
    for (const id of changedEventIds) await meiliService.upsertOccurrencesForEvent(pool, id);
    let seriesReindexed = 0;
    for (const id of [...new Set(changes.filter((c) => c.table === "event_series").map((c) => c.id))]) {
      try {
        await meili.index(SERIES_INDEX).getDocument(id);
      } catch {
        continue; // not in the series index — nothing to refresh
      }
      await meiliService.upsertSeriesDoc(pool, id);
      seriesReindexed++;
    }
    console.log(`Search index refreshed: ${changedEventIds.length} event(s), ${seriesReindexed} series doc(s).`);
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
