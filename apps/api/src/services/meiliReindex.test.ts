import { Pool } from "pg";
import { describe, expect, it, vi } from "vitest";

import { acquireReindexLock, rebuildIndexesWithSwap, releaseReindexLock, SWAP_WAIT_MS } from "./meiliReindex";
import type { MeilisearchService } from "./meiliService";

function fakeMeili(swapStatus: "succeeded" | "failed") {
  const calls: string[] = [];
  let uid = 0;
  const client = {
    deleteIndex: vi.fn(async (name: string) => { calls.push(`delete ${name}`); return { taskUid: ++uid }; }),
    index: vi.fn((name: string) => ({
      addDocuments: vi.fn(async (docs: unknown[]) => { calls.push(`add ${name} ${docs.length}`); return { taskUid: ++uid }; }),
    })),
    swapIndexes: vi.fn(async () => { calls.push("swap"); return { taskUid: 999 }; }),
    waitForTask: vi.fn(async (taskUid: number, opts: { timeOutMs: number }) => {
      if (taskUid === 999) {
        calls.push(`wait swap ${opts.timeOutMs}`);
        return { status: swapStatus, error: swapStatus === "failed" ? { code: "x" } : null };
      }
      return { status: "succeeded" };
    }),
  };
  const service = {
    client,
    applyOccurrenceIndexSettings: vi.fn(async () => {}),
    applySeriesIndexSettings: vi.fn(async () => {}),
    fetchOccurrenceDocs: vi.fn(async () => Array.from({ length: 1200 }, (_, i) => ({ id: i }))),
    fetchSeriesDocs: vi.fn(async (_p: unknown, size: number, offset: number) =>
      offset >= 700 ? [] : Array.from({ length: Math.min(size, 700 - offset) }, (_, i) => ({ id: offset + i }))),
  } as unknown as MeilisearchService;
  return { service, calls };
}

describe("rebuildIndexesWithSwap", () => {
  it("waits up to 10 minutes for the swap, then deletes the old copies", async () => {
    const { service, calls } = fakeMeili("succeeded");
    const result = await rebuildIndexesWithSwap({} as Pool, service);
    expect(SWAP_WAIT_MS).toBe(600_000);
    expect(calls).toContain(`wait swap ${SWAP_WAIT_MS}`);
    expect(calls.slice(-2)).toEqual(["delete event_occurrences_shadow", "delete event_series_shadow"]);
    expect(calls.filter((c) => c.startsWith("add event_occurrences_shadow")).length).toBe(3);
    expect(result).toMatchObject({ occurrences: 1200, series: 700 });
  });

  it("throws when the swap task fails, and never deletes the shadow (it may hold the only good copy)", async () => {
    const { service, calls } = fakeMeili("failed");
    await expect(rebuildIndexesWithSwap({} as Pool, service)).rejects.toThrow(/swap task 999 failed/);
    expect(calls.indexOf("swap")).toBeGreaterThan(-1);
    expect(calls.slice(calls.indexOf("swap")).some((c) => c.startsWith("delete"))).toBe(false);
  });
});

const dbUrl = process.env.SERIES_SQL_TEST_DATABASE_URL;
describe.skipIf(!dbUrl)("rebuild lock (Postgres advisory lock)", () => {
  it("a second rebuild cannot start while one holds the lock, and can after release", async () => {
    const pool = new Pool({ connectionString: dbUrl, max: 3 });
    try {
      const first = await acquireReindexLock(pool, false);
      expect(first).not.toBeNull();
      expect(await acquireReindexLock(pool, false)).toBeNull();
      await releaseReindexLock(first!);
      const again = await acquireReindexLock(pool, false);
      expect(again).not.toBeNull();
      await releaseReindexLock(again!);
    } finally {
      await pool.end();
    }
  });
});
