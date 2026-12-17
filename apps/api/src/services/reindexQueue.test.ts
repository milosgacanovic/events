import { describe, expect, it, vi } from "vitest";

import { createReindexQueue } from "./reindexQueue";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => { resolve = r; });
  return { promise, resolve };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

function setup() {
  const lockGate = { current: deferred() };
  lockGate.current.resolve(); // lock free by default
  const builds: Array<ReturnType<typeof deferred>> = [];
  const events: string[] = [];
  const queue = createReindexQueue({
    acquireLock: async () => {
      await lockGate.current.promise;
      events.push("lock");
      return async () => { events.push("unlock"); };
    },
    rebuild: () => {
      const d = deferred();
      builds.push(d);
      events.push(`build${builds.length}`);
      return d.promise;
    },
    onError: vi.fn(),
  });
  return { queue, builds, events, lockGate };
}

describe("reindex queue", () => {
  it("starts when idle", async () => {
    const { queue, builds } = setup();
    expect(queue.request()).toBe("started");
    await tick();
    expect(builds).toHaveLength(1);
    builds[0].resolve();
    await queue.idle();
    expect(queue.state().running).toBe(false);
  });

  it("a request during a rebuild is queued and runs exactly one follow-up rebuild", async () => {
    const { queue, builds, events } = setup();
    queue.request();
    await tick();
    expect(queue.request()).toBe("queued");
    expect(queue.request()).toBe("queued");
    expect(queue.request()).toBe("queued");
    builds[0].resolve();
    await tick(); await tick();
    expect(builds).toHaveLength(2); // three requests → one follow-up
    builds[1].resolve();
    await queue.idle();
    expect(events).toEqual(["lock", "build1", "unlock", "lock", "build2", "unlock"]);
  });

  it("while waiting for the lock (nightly running), a request needs no extra rebuild", async () => {
    const { queue, builds, lockGate } = setup();
    lockGate.current = deferred(); // nightly holds the lock
    expect(queue.request()).toBe("started");
    await tick();
    expect(queue.state().phase).toBe("waiting_for_lock");
    expect(queue.request()).toBe("queued");
    lockGate.current.resolve();
    await tick(); await tick();
    expect(builds).toHaveLength(1);
    builds[0].resolve();
    await queue.idle();
    expect(builds).toHaveLength(1);
  });

  it("a failed rebuild releases the lock and still runs the queued follow-up", async () => {
    const onError = vi.fn();
    let n = 0;
    const releases: number[] = [];
    const queue = createReindexQueue({
      acquireLock: async () => async () => { releases.push(n); },
      rebuild: async () => { n += 1; await tick(); if (n === 1) throw new Error("swap failed"); },
      onError,
    });
    queue.request();
    await tick();
    expect(queue.request()).toBe("queued");
    await queue.idle();
    expect(n).toBe(2);
    expect(releases).toEqual([1, 2]);
    expect(onError).toHaveBeenCalledTimes(1);
  });
});
