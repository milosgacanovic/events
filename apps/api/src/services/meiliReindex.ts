import type { MeiliSearch } from "meilisearch";
import type { Pool, PoolClient } from "pg";

import { type MeilisearchService, OCCURRENCES_INDEX, SERIES_INDEX } from "./meiliService";

/**
 * No-disruption rebuild of both search indexes via an atomic index swap.
 * Used by the nightly script (scripts/reindexMeili.ts) and by
 * POST /admin/events/reindex, which the importer calls after every run.
 *
 * Build the new docs into shadow indexes (`*_shadow`), apply identical
 * settings, then swap. Queries hit the fully populated live index right up to
 * the swap and the fully populated new index after it. After the swap the
 * shadow UIDs hold the old data; they are deleted so a second full copy does
 * not sit in Meili's memory.
 */

const BATCH_SIZE = 500;
/** Prod swaps take 40–125 s; 10 min leaves room without hiding a stuck task. */
export const SWAP_WAIT_MS = 10 * 60_000;
const DELETE_WAIT_MS = 5 * 60_000;
const INDEXING_WAIT_MS = 10 * 60_000;
const OCCURRENCES_SHADOW = `${OCCURRENCES_INDEX}_shadow`;
const SERIES_SHADOW = `${SERIES_INDEX}_shadow`;

/**
 * Postgres advisory lock shared by every process that rebuilds the indexes
 * (the API's admin route and the nightly script run in different processes).
 * Two overlapping rebuilds once left event_series without a primary key.
 */
const REINDEX_LOCK_KEY = 72_310_044;

export type ReindexLog = (message: string) => void;

async function deleteIndexIfExists(client: MeiliSearch, uid: string): Promise<void> {
  try {
    const task = await client.deleteIndex(uid);
    await client.waitForTask(task.taskUid, { timeOutMs: DELETE_WAIT_MS });
  } catch {
    // index didn't exist — nothing to do
  }
}

/**
 * Take the cross-process rebuild lock. `wait: false` returns null at once if
 * another rebuild holds it; `wait: true` blocks until it is free.
 */
export async function acquireReindexLock(pool: Pool, wait: boolean): Promise<PoolClient | null> {
  const conn = await pool.connect();
  try {
    if (wait) {
      await conn.query("SELECT pg_advisory_lock($1)", [REINDEX_LOCK_KEY]);
      return conn;
    }
    const { rows } = await conn.query<{ ok: boolean }>("SELECT pg_try_advisory_lock($1) AS ok", [REINDEX_LOCK_KEY]);
    if (rows[0]?.ok) return conn;
    conn.release();
    return null;
  } catch (err) {
    conn.release();
    throw err;
  }
}

export async function releaseReindexLock(conn: PoolClient): Promise<void> {
  try {
    await conn.query("SELECT pg_advisory_unlock($1)", [REINDEX_LOCK_KEY]);
  } finally {
    conn.release();
  }
}

/** Rebuild both indexes and swap them in. Caller holds the rebuild lock. */
export async function rebuildIndexesWithSwap(
  pool: Pool,
  meiliService: MeilisearchService,
  log: ReindexLog = () => {},
): Promise<{ occurrences: number; series: number; swapSeconds: number }> {
  const client = meiliService.client;

  log("Cleaning up any leftover shadow indexes...");
  await deleteIndexIfExists(client, OCCURRENCES_SHADOW);
  await deleteIndexIfExists(client, SERIES_SHADOW);

  // --- Occurrence shadow ---------------------------------------------------
  log(`Building shadow index ${OCCURRENCES_SHADOW}...`);
  await meiliService.applyOccurrenceIndexSettings(OCCURRENCES_SHADOW);
  const occShadow = client.index(OCCURRENCES_SHADOW);
  const occDocs = await meiliService.fetchOccurrenceDocs(pool);
  log(`Fetched ${occDocs.length} occurrence docs.`);
  let lastOccTaskUid: number | null = null;
  for (let i = 0; i < occDocs.length; i += BATCH_SIZE) {
    const task = await occShadow.addDocuments(occDocs.slice(i, i + BATCH_SIZE));
    lastOccTaskUid = task.taskUid;
  }
  if (lastOccTaskUid !== null) {
    log("Waiting for occurrence shadow indexing to settle...");
    await client.waitForTask(lastOccTaskUid, { timeOutMs: INDEXING_WAIT_MS });
  }

  // --- Series shadow -------------------------------------------------------
  log(`Building shadow index ${SERIES_SHADOW}...`);
  await meiliService.applySeriesIndexSettings(SERIES_SHADOW);
  const seriesShadow = client.index(SERIES_SHADOW);
  let seriesOffset = 0;
  let seriesAdded = 0;
  let lastSeriesTaskUid: number | null = null;
  while (true) {
    const batch = await meiliService.fetchSeriesDocs(pool, BATCH_SIZE, seriesOffset);
    if (batch.length === 0) break;
    const task = await seriesShadow.addDocuments(batch);
    lastSeriesTaskUid = task.taskUid;
    seriesAdded += batch.length;
    seriesOffset += BATCH_SIZE;
  }
  log(`Added ${seriesAdded} series docs.`);
  if (lastSeriesTaskUid !== null) {
    log("Waiting for series shadow indexing to settle...");
    await client.waitForTask(lastSeriesTaskUid, { timeOutMs: INDEXING_WAIT_MS });
  }

  // --- Atomic swap (one task: both flip together or neither does) ----------
  log("Swapping shadow indexes into live...");
  const swapTask = await client.swapIndexes([
    { indexes: [OCCURRENCES_INDEX, OCCURRENCES_SHADOW] },
    { indexes: [SERIES_INDEX, SERIES_SHADOW] },
  ]);
  // A 60 s wait logged successful swaps as timeouts and skipped the cleanup
  // below, leaving the old copy in Meili. Wait long enough, and fail loudly
  // only if the task itself failed.
  const swapStarted = Date.now();
  const swapResult = await client.waitForTask(swapTask.taskUid, { timeOutMs: SWAP_WAIT_MS, intervalMs: 1000 });
  if (swapResult.status !== "succeeded") {
    throw new Error(`Index swap task ${swapTask.taskUid} ${swapResult.status}: ${JSON.stringify(swapResult.error ?? null)}`);
  }
  const swapSeconds = Math.round((Date.now() - swapStarted) / 1000);
  log(`Swap succeeded in ${swapSeconds}s (task ${swapTask.taskUid}).`);

  // --- Cleanup: the shadow UIDs now hold the old data ----------------------
  log("Dropping old (now-shadow-named) indexes...");
  await deleteIndexIfExists(client, OCCURRENCES_SHADOW);
  await deleteIndexIfExists(client, SERIES_SHADOW);

  return { occurrences: occDocs.length, series: seriesAdded, swapSeconds };
}
