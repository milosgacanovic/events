/**
 * Coalescing queue for full index rebuilds requested through
 * POST /admin/events/reindex (the importer calls it after every run).
 *
 * A request is never dropped:
 * - nothing running → a rebuild starts ("started");
 * - a rebuild is waiting for the cross-process lock (the nightly script holds
 *   it) and has not read any data yet → it will include this request's
 *   changes, nothing more to do ("queued");
 * - a rebuild is already reading/building → one more rebuild runs right after
 *   it ("queued"). Any number of requests during one rebuild collapse into a
 *   single follow-up, which reads the data fresh.
 */
export type ReindexRequestStatus = "started" | "queued";

export type ReindexQueue = {
  request(): ReindexRequestStatus;
  /** Resolves when the queue is idle (tests, shutdown). */
  idle(): Promise<void>;
  state(): { running: boolean; phase: "idle" | "waiting_for_lock" | "building"; rerunPending: boolean };
};

export function createReindexQueue(deps: {
  /** Blocks until the cross-process rebuild lock is held; returns its release. */
  acquireLock: () => Promise<() => Promise<void>>;
  rebuild: () => Promise<void>;
  onError: (err: unknown) => void;
}): ReindexQueue {
  let phase: "idle" | "waiting_for_lock" | "building" = "idle";
  let rerunPending = false;
  let loop: Promise<void> | null = null;

  async function run(): Promise<void> {
    do {
      rerunPending = false;
      phase = "waiting_for_lock";
      let release: (() => Promise<void>) | null = null;
      try {
        release = await deps.acquireLock();
        phase = "building";
        await deps.rebuild();
      } catch (err) {
        deps.onError(err);
      } finally {
        if (release) await release().catch(deps.onError);
      }
    } while (rerunPending);
    phase = "idle";
  }

  return {
    request() {
      if (phase === "idle") {
        loop = run().finally(() => { loop = null; });
        return "started";
      }
      // Still waiting for the lock: the coming rebuild reads the data after
      // this request, so it already covers it.
      if (phase === "building") rerunPending = true;
      return "queued";
    },
    idle: () => loop ?? Promise.resolve(),
    state: () => ({ running: phase !== "idle", phase, rerunPending }),
  };
}
