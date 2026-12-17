/**
 * The two e-mail digest queries return date_only and ends_at_utc, so the
 * e-mails can show date-only events without a time. Runs the real queries
 * against the real schema inside a READ ONLY transaction (nothing can be
 * written). Skipped unless SERIES_SQL_TEST_DATABASE_URL is set.
 */
import { Pool, type QueryResult } from "pg";
import { describe, expect, it } from "vitest";

import { listPendingNotifications } from "./alertRepo";
import { findNewMatchingEvents } from "./savedSearchRepo";

const url = process.env.SERIES_SQL_TEST_DATABASE_URL;

describe.skipIf(!url)("e-mail digest queries", () => {
  it("select date_only and ends_at_utc", async () => {
    const pool = new Pool({ connectionString: url, max: 1 });
    const client = await pool.connect();
    const fields: string[][] = [];
    const recording = {
      query: async (text: string, values?: unknown[]) => {
        const result: QueryResult = await client.query(text, values);
        fields.push(result.fields.map((f) => f.name));
        return result;
      },
    } as unknown as Pool;
    try {
      await client.query("BEGIN READ ONLY");
      await listPendingNotifications(recording);
      await findNewMatchingEvents(recording, "00000000-0000-0000-0000-000000000000", "2100-01-01T00:00:00Z",
        ["00000000-0000-0000-0000-000000000000"], 1);
      expect(fields).toHaveLength(2);
      for (const f of fields) {
        expect(f).toContain("date_only");
        expect(f).toContain("ends_at_utc");
        expect(f).toContain("starts_at_utc");
      }
    } finally {
      await client.query("ROLLBACK");
      client.release();
      await pool.end();
    }
  });
});
