import { Pool } from "pg";

import { config } from "../config";
import { applyHostMerge, planHostMerge, type HostMergePlan, type HostMergeRequest } from "../db/hostMergeRepo";
import { syncSeriesForEvent } from "../services/eventLifecycleService";
import { MeilisearchService } from "../services/meiliService";

/**
 * Merge duplicate hosts into a real one, and/or remove junk hosts.
 * Dry run by default; nothing is written without --apply.
 *
 *   --into <slug>          the real host (never modified)
 *   --merge <a,b,...>      duplicates: events + follows move to --into,
 *                          host deleted, /hosts/<a> 301 → /hosts/<into>
 *   --remove <c,d,...>     not hosts at all: events move to --into,
 *                          host deleted, /hosts/<c> 404 (no redirect)
 *   --apply                write (re-plans inside the transaction)
 *
 * Usage (inside the API container):
 *   node /app/apps/api/dist/scripts/mergeHosts.js --into alex-svoboda \
 *     --merge alex-svoboda-in-cirali --remove turkey [--apply]
 */

function parseArgs(argv: string[]): HostMergeRequest & { apply: boolean } {
  const out = { into: "", merge: [] as string[], remove: [] as string[], apply: false };
  const list = (v: string | undefined) => (v ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--apply") out.apply = true;
    else if (arg === "--into") out.into = (argv[++i] ?? "").trim();
    else if (arg === "--merge") out.merge.push(...list(argv[++i]));
    else if (arg === "--remove") out.remove.push(...list(argv[++i]));
    else throw new Error(`unknown argument: ${arg}`);
  }
  if (!out.into) throw new Error("--into <slug> is required");
  return out;
}

function printPlan(plan: HostMergePlan): void {
  const t = plan.target;
  console.log(`Target: ${t ? `${t.slug} — "${t.name}" (${t.status}, ${t.id})` : "NOT FOUND"}`);
  const sourceSlugs = new Set(plan.entries.map((e) => e.host.slug));
  for (const entry of plan.entries) {
    const action = entry.kind === "merge" ? `MERGE → 301 /hosts/${t?.slug}` : "REMOVE → 404, no redirect";
    console.log(`\n[${action}] ${entry.host.slug} — "${entry.host.name}" (${entry.host.status}, ${entry.host.id})`);
    if (entry.links.length === 0) console.log("  events: none");
    for (const l of entry.links) {
      const when = l.startsAt ? l.startsAt.slice(0, 10) : "no date";
      const otherSources = l.eventHosts.filter((h) => h !== entry.host.slug && sourceSlugs.has(h));
      const note = l.targetAlreadyLinked
        ? "target already linked → link dropped"
        : otherSources.length
          ? `becomes one ${t?.slug} link together with ${otherSources.join(", ")}`
          : "link moves to target";
      console.log(`  event ${when} ${l.eventStatus.padEnd(9)} /events/${l.eventSlug}`);
      console.log(`        hosts now: ${l.eventHosts.join(", ")}; ${note}`);
    }
    const s = entry.side;
    console.log(
      `  related rows: host_users ${s.hostUsers}, follows ${s.userAlerts}` +
        `${entry.kind === "merge" ? " (move)" : " (deleted)"}, locations ${s.locations}, practices ${s.practices}, ` +
        `profile roles ${s.profileRoles} (deleted with host), editor applications claiming it ${s.editorApplications} (claim cleared)` +
        `${s.redirectsIn.length ? `, older redirects re-pointed: ${s.redirectsIn.join(", ")}` : ""}`,
    );
  }
  console.log(`\nEvents affected: ${plan.affectedEventIds.length} (event rows, slugs and URLs unchanged)`);
  if (plan.problems.length) console.log(`\nBLOCKED:\n- ${plan.problems.join("\n- ")}`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const pool = new Pool({ connectionString: config.DATABASE_URL });
  try {
    const plan = await planHostMerge(pool, args);
    printPlan(plan);
    if (plan.problems.length) process.exitCode = 1;
    if (!args.apply) {
      console.log("\nDry run — nothing written. Re-run with --apply.");
      return;
    }
    if (plan.problems.length) return;

    const result = await applyHostMerge(pool, args, "script:mergeHosts");
    console.log(
      `\nApplied: ${result.linksAdded} link(s) added to target, ${result.linksRemoved} source link(s) removed, ` +
        `${result.alertsMoved} follow(s) moved, ${result.plan.entries.length} host(s) deleted.`,
    );
    if (result.redirects.length) console.log(`Redirects → /hosts/${args.into}: ${result.redirects.join(", ")}`);

    // Occurrence docs and series rows carry host ids/names.
    const meili = new MeilisearchService(config.MEILI_URL, config.MEILI_MASTER_KEY);
    for (const eventId of result.plan.affectedEventIds) {
      await syncSeriesForEvent(pool, meili, eventId, "host.merge");
      await meili.upsertOccurrencesForEvent(pool, eventId).catch((err) => {
        console.error(`search refresh failed for event ${eventId}:`, err);
      });
    }
    console.log(`Series + search refreshed for ${result.plan.affectedEventIds.length} event(s).`);
  } finally {
    await pool.end();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
