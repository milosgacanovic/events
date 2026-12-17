import { Pool } from "pg";

import { config } from "../config";
import { MeilisearchService } from "../services/meiliService";
import { acquireReindexLock, rebuildIndexesWithSwap, releaseReindexLock } from "../services/meiliReindex";

/**
 * Nightly (and manual) no-disruption rebuild of both search indexes via an
 * atomic swap. The work lives in services/meiliReindex.ts, shared with
 * POST /admin/events/reindex; both take the same Postgres advisory lock, so
 * this waits for an importer-triggered rebuild to finish instead of
 * overlapping it.
 */
async function main() {
  const pool = new Pool({ connectionString: config.DATABASE_URL });
  // eslint-disable-next-line no-console
  const log = (message: string) => console.log(message);
  try {
    const meiliService = new MeilisearchService(config.MEILI_URL, config.MEILI_MASTER_KEY);
    log("Waiting for the rebuild lock...");
    const lock = await acquireReindexLock(pool, true);
    if (!lock) throw new Error("could not take the rebuild lock");
    try {
      const result = await rebuildIndexesWithSwap(pool, meiliService, log);
      log(`Done: ${result.occurrences} occurrences, ${result.series} series.`);
    } finally {
      await releaseReindexLock(lock);
    }
  } finally {
    await pool.end();
  }
}

main().catch((error) => {
  // eslint-disable-next-line no-console
  console.error(error);
  process.exit(1);
});
