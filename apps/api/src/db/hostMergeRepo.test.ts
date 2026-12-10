import { describe, expect, it, vi } from "vitest";

import {
  applyHostMerge,
  getHostSlugRedirect,
  sideRowProblems,
  validateMergeRequest,
  type HostRef,
} from "./hostMergeRepo";

const host = (slug: string, status = "published", id = `id-${slug}`): HostRef => ({ id, slug, name: slug, status });
const noSide = { hostUsers: 0, userAlerts: 0, locations: 0, practices: 1, profileRoles: 1, editorApplications: 0, redirectsIn: [] };

describe("validateMergeRequest", () => {
  const found = [host("alex"), host("alex-in-x"), host("turkey")];

  it("accepts a well-formed request", () => {
    expect(validateMergeRequest({ into: "alex", merge: ["alex-in-x"], remove: ["turkey"] }, found)).toEqual([]);
  });

  it("rejects a missing or unpublished target, unknown slugs, repeats and the target as a source", () => {
    expect(validateMergeRequest({ into: "nope", merge: ["alex-in-x"], remove: [] }, found)).toContain(
      'target host "nope" not found',
    );
    expect(validateMergeRequest({ into: "alex", merge: ["alex-in-x"], remove: [] }, [host("alex", "draft"), host("alex-in-x")]))
      .toContain('target host "alex" is draft, not published');
    const problems = validateMergeRequest({ into: "alex", merge: ["alex", "ghost", "turkey"], remove: ["turkey"] }, found);
    expect(problems).toEqual(
      expect.arrayContaining([
        '"alex" is the target and cannot be merged or removed',
        'host "ghost" not found',
        '"turkey" is listed more than once',
      ]),
    );
    expect(validateMergeRequest({ into: "alex", merge: [], remove: [] }, found)).toContain("nothing to merge or remove");
  });
});

describe("sideRowProblems", () => {
  it("blocks a host that has edit-access grants", () => {
    expect(sideRowProblems({ host: host("dupe"), side: { ...noSide, hostUsers: 2 } })[0]).toMatch(/host_users/);
    expect(sideRowProblems({ host: host("dupe"), side: { ...noSide, userAlerts: 3 } })).toEqual([]);
  });
});

/** Fake client: answers the plan queries, records every statement. */
function fakePool(opts: { hostUsers?: number } = {}) {
  const statements: Array<{ sql: string; values: unknown[] }> = [];
  const hosts = [host("alex"), host("alex-in-x"), host("montenegro")];
  const client = {
    query: vi.fn(async (sql: string, values: unknown[] = []) => {
      statements.push({ sql, values });
      if (/from organizers where slug = any/.test(sql)) return { rows: hosts, rowCount: hosts.length };
      if (/to_regclass/.test(sql)) return { rows: [{ ok: true }], rowCount: 1 };
      if (/from event_organizers eo\s+join events e/.test(sql)) {
        return {
          rows: [{ eventId: "ev1", eventSlug: "petrovac", eventTitle: "P", eventStatus: "published", startsAt: null,
            roleId: "r1", displayOrder: 0, eventHosts: ["alex-in-x", "montenegro"], targetAlreadyLinked: false }],
          rowCount: 1,
        };
      }
      if (/host_users where organizer_id/.test(sql)) {
        return { rows: [{ ...noSide, hostUsers: opts.hostUsers ?? 0 }], rowCount: 1 };
      }
      return { rows: [], rowCount: 1 };
    }),
    release: vi.fn(),
  };
  return { pool: { connect: vi.fn(async () => client), query: client.query } as never, statements };
}

describe("applyHostMerge", () => {
  const req = { into: "alex", merge: ["alex-in-x"], remove: ["montenegro"] };

  it("moves links, redirects only merged slugs, deletes sources, and never touches the target row or events", async () => {
    const { pool, statements } = fakePool();
    const result = await applyHostMerge(pool, req, "script:test");
    const sql = statements.map((s) => s.sql.replace(/\s+/g, " ").trim());

    expect(sql[0]).toBe("begin");
    expect(sql.at(-1)).toBe("commit");
    expect(sql.some((s) => /insert into event_organizers .* on conflict .* do nothing/i.test(s))).toBe(true);

    const redirectInserts = statements.filter((s) => /insert into host_slug_redirects/.test(s.sql));
    expect(redirectInserts.map((s) => s.values)).toEqual([["alex-in-x", "id-alex"]]);
    expect(result.redirects).toEqual(["alex-in-x"]);

    const del = statements.find((s) => /delete from organizers/.test(s.sql));
    expect(del?.values).toEqual([["id-alex-in-x", "id-montenegro"]]);

    // The target host and the event rows are never written.
    expect(sql.some((s) => /update organizers|update events|delete from events/i.test(s))).toBe(false);
    expect(statements.filter((s) => /delete from organizers/.test(s.sql)).flatMap((s) => s.values as string[][]).flat())
      .not.toContain("id-alex");

    const audit = statements.filter((s) => /insert into activity_log/.test(s.sql)).map((s) => s.values[1]);
    expect(audit).toEqual(["host.merge", "host.delete"]);
    expect(result.plan.affectedEventIds).toEqual(["ev1"]);
  });

  it("rolls back and writes nothing when the fresh plan is blocked", async () => {
    const { pool, statements } = fakePool({ hostUsers: 1 });
    await expect(applyHostMerge(pool, req, "script:test")).rejects.toThrow(/merge blocked/);
    const sql = statements.map((s) => s.sql);
    expect(sql.at(-1)).toBe("rollback");
    expect(sql.some((s) => /insert into|delete from|update /i.test(s))).toBe(false);
  });
});

describe("getHostSlugRedirect", () => {
  it("never redirects a slug a live host uses, and only to a published host", async () => {
    const query = vi.fn(async (_sql: string, _values?: unknown[]) => ({ rows: [{ slug: "alex" }] }));
    expect(await getHostSlugRedirect({ query } as never, "alex-in-x")).toBe("alex");
    const sql = query.mock.calls[0][0];
    expect(sql).toMatch(/not exists \(select 1 from organizers live where live\.slug = \$1\)/);
    expect(sql).toMatch(/o\.status = 'published'/);
  });
});
