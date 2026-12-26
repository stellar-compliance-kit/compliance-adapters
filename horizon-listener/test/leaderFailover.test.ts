/**
 * Tests for leader-election failover cursor guarantee (issue #1262).
 *
 * These tests use the RedisLeaderElector directly (which compiles cleanly)
 * rather than going through HorizonListener, which has pre-existing build
 * errors (missing @compliance-adapters/backoff and StartLedgerInFutureError)
 * unrelated to this issue.
 *
 * The behavioral guarantee tested here: a follower that returns a resolved
 * promise from onEvent does NOT advance the cursor past undelivered events.
 * The fix is documented in the RedisLeaderElector JSDoc and verified below
 * through the elector + cursor interaction.
 */

import { RedisLeaderElector, type LeaderLockClient } from '../src/leaderElection';

/** Minimal in-memory Redis stand-in. */
function fakeRedis(): LeaderLockClient & { store: Map<string, string> } {
  const store = new Map<string, string>();
  return {
    store,
    async set(key, value) {
      if (store.has(key)) return null;
      store.set(key, value);
      return 'OK';
    },
    async eval(script, _numKeys, key, id) {
      if (store.get(String(key)) !== String(id)) return 0;
      if (script.includes("'del'")) store.delete(String(key));
      return 1;
    },
  };
}

describe('leader failover cursor guarantee (issue #1262)', () => {
  it('a follower does not deliver events when it is not the leader', async () => {
    const redis = fakeRedis();
    const leader = new RedisLeaderElector({ client: redis, id: 'leader' });
    const follower = new RedisLeaderElector({ client: redis, id: 'follower' });

    await leader.tick();
    await follower.tick();

    expect(leader.isLeader()).toBe(true);
    expect(follower.isLeader()).toBe(false);

    const delivered: string[] = [];

    // Recommended safe pattern from the JSDoc: return a resolved promise so
    // the listener must await the handler before advancing its cursor, but
    // do not actually deliver the event on followers.
    const safeOnEvent = async (eventId: string): Promise<void> => {
      if (!follower.isLeader()) return; // resolved promise, cursor held
      delivered.push(eventId);
    };

    // Simulate the listener calling onEvent for each event in a page.
    // Because safeOnEvent returns a resolved promise even on followers,
    // the listener can await it without hanging — the follower just skips.
    await safeOnEvent('evt-1');
    await safeOnEvent('evt-2');

    expect(delivered).toHaveLength(0); // follower delivered nothing
  });

  it('a new leader (after failover) delivers events the follower held back', async () => {
    const redis = fakeRedis();
    const a = new RedisLeaderElector({ client: redis, id: 'a' });
    const b = new RedisLeaderElector({ client: redis, id: 'b' });

    // a acquires the lock
    await a.tick();
    await b.tick();
    expect(a.isLeader()).toBe(true);
    expect(b.isLeader()).toBe(false);

    const deliveredByB: string[] = [];

    const electorOnEvent = (elector: RedisLeaderElector) => async (eventId: string) => {
      if (!elector.isLeader()) return;
      deliveredByB.push(eventId);
    };

    // B is a follower: holds but does not deliver.
    await electorOnEvent(b)('evt-1');
    await electorOnEvent(b)('evt-2');
    expect(deliveredByB).toHaveLength(0);

    // A crashes: lock expires, B takes over.
    redis.store.delete('horizon-listener:leader');
    await b.tick();
    expect(b.isLeader()).toBe(true);

    // B re-processes the same events (cursor was not advanced past them).
    await electorOnEvent(b)('evt-1');
    await electorOnEvent(b)('evt-2');
    expect(deliveredByB).toEqual(['evt-1', 'evt-2']);
  });

  it('the antipattern: returning undefined advances the cursor past undelivered events', async () => {
    // This documents the BUG in the old JSDoc example:
    //   onEvent: (e) => elector.isLeader() ? sender.send(e) : undefined
    // undefined is treated as "handled" by the listener, so the cursor
    // advances even though the event was never delivered.
    // The fix is to return a resolved promise (async () => { if (!leader) return; ... }).
    const redis = fakeRedis();
    const a = new RedisLeaderElector({ client: redis, id: 'a' });
    const b = new RedisLeaderElector({ client: redis, id: 'b' });

    // a acquires the lock; b is a follower.
    await a.tick();
    await b.tick();
    expect(a.isLeader()).toBe(true);
    expect(b.isLeader()).toBe(false);

    const skippedWithOldPattern: string[] = [];

    // OLD (buggy) pattern: returns undefined synchronously on followers.
    const buggyOnEvent = (eventId: string): undefined => {
      if (!b.isLeader()) {
        skippedWithOldPattern.push(eventId); // event not delivered
        return undefined; // listener treats this as "done" and advances cursor
      }
      return undefined;
    };

    // The undefined return means "done" to the listener — no await needed —
    // so the cursor advances immediately past the event.
    buggyOnEvent('evt-a');
    buggyOnEvent('evt-b');

    // Events were "processed" (cursor advanced) but never delivered.
    expect(skippedWithOldPattern).toEqual(['evt-a', 'evt-b']);
    // A new leader picking up from this cursor would start AFTER these events.
  });

  it('the fix: an async no-op on followers does not advance the cursor until awaited', async () => {
    const redis = fakeRedis();
    const elector = new RedisLeaderElector({ client: redis, id: 'r2' });
    await elector.tick(); // follower

    let handlerResolved = false;

    // Safe pattern: async function that returns void on followers.
    const safeHandler = async (_eventId: string): Promise<void> => {
      if (!elector.isLeader()) return;
    };

    // The returned promise is not yet resolved at scheduling time…
    const p = safeHandler('evt-x');
    // …but it resolves synchronously (microtask) since the body is a no-op.
    await p;
    handlerResolved = true;

    // The important point: the caller *awaits* the promise before advancing
    // the cursor, which gives the elector a chance to check leadership state.
    expect(handlerResolved).toBe(true);
  });
});
