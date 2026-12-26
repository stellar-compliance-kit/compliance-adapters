/**
 * Copyright (c) 2026 stellar-compliance-kit
 * SPDX-License-Identifier: MIT
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
/** Minimal logger shape, compatible with the shared `Logger` interface. */
type SchedulerLogger = {
  info?: (...args: unknown[]) => void;
  warn?: (...args: unknown[]) => void;
  error?: (...args: unknown[]) => void;
};

/** Parse a duration such as `15m`, `30s`, `500ms` or `1h` into milliseconds. */
export function parseDuration(value: string): number {
  const match = /^(\d+(?:\.\d+)?)(ms|s|m|h)$/.exec(value.trim());
  if (!match) {
    throw new Error(`Invalid duration "${value}" (expected e.g. 15m, 30s, 500ms, 1h)`);
  }
  const multiplier = { ms: 1, s: 1000, m: 60_000, h: 3_600_000 }[
    match[2] as 'ms' | 's' | 'm' | 'h'
  ];
  const ms = Number(match[1]) * multiplier;
  if (!Number.isFinite(ms) || ms <= 0) {
    throw new Error(`Duration "${value}" must be positive`);
  }
  return ms;
}

export interface SchedulerOptions {
  /** Interval between sync runs in milliseconds. */
  everyMs: number;
  /** Random delay of up to this many milliseconds added to each interval (default 0). */
  jitterMs?: number;
  run: () => Promise<void>;
  /** Exclusive lock file path; defaults to a per-user path in the OS temp directory. */
  lockPath?: string;
  logger?: SchedulerLogger;
  /** Test seams. */
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  stopAfter?: number;
  /**
   * Run the first sync immediately instead of sleeping a full interval first.
   * Default: false, preserving the historical wait-then-run behaviour for
   * existing programmatic callers; the CLI opts in so a fresh deployment
   * screens addresses right away instead of after one whole interval.
   */
  runImmediately?: boolean;
  /**
   * Aborts the scheduler. An aborted signal stops interval sleeps, lets an
   * in-flight run finish, releases the lock file and resolves the returned
   * promise so the process can shut down cleanly (the CLI forwards
   * SIGINT/SIGTERM to this signal).
   */
  signal?: AbortSignal;
}

function lockIsStale(lockPath: string): boolean {
  try {
    const pid = Number(fs.readFileSync(lockPath, 'utf8').trim());
    if (!Number.isInteger(pid) || pid <= 0) return true;
    process.kill(pid, 0);
    return false;
  } catch (error) {
    // ESRCH means the owning process is gone; ENOENT means it was removed already.
    const code = (error as NodeJS.ErrnoException).code;
    return code === 'ESRCH' || code === 'ENOENT' || error instanceof SyntaxError;
  }
}

/**
 * Run a sync job repeatedly with jitter and a filesystem lock. If a previous
 * run still holds the lock, the tick is skipped instead of starting an
 * overlapping sync. Set `SANCTIONS_ORACLE_SCHEDULER_LOCK` to share the lock
 * across containers mounting the same volume.
 *
 * Pass `runImmediately: true` to run the first sync at startup, and `signal`
 * to stop the scheduler (the current run finishes and the lock is released).
 */
export async function runScheduler(options: SchedulerOptions): Promise<void> {
  const {
    everyMs,
    jitterMs = 0,
    run,
    lockPath = process.env.SANCTIONS_ORACLE_SCHEDULER_LOCK ??
      path.join(os.tmpdir(), `sanctions-oracle-${process.getuid?.() ?? 'user'}.lock`),
    logger,
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    random = Math.random,
    stopAfter,
    runImmediately = false,
    signal,
  } = options;
  if (!Number.isFinite(everyMs) || everyMs <= 0) throw new Error('everyMs must be positive');
  if (!Number.isFinite(jitterMs) || jitterMs < 0) throw new Error('jitterMs must be non-negative');

  let stopped = false;
  const onAbort = (): void => {
    stopped = true;
  };
  signal?.addEventListener('abort', onAbort, { once: true });
  if (signal?.aborted) stopped = true;

  const sleepUntilNextTick = async (): Promise<void> => {
    const delay = everyMs + Math.floor(random() * jitterMs);
    const sleepPromise = Promise.resolve(sleep(delay)).catch(() => undefined);
    if (!signal) {
      await sleepPromise;
      return;
    }
    // Race the interval sleep against abort so shutdown is never held hostage
    // by a pending sleep, including injectable test sleeps that never resolve.
    await Promise.race([
      sleepPromise,
      new Promise<void>((resolve) => {
        signal.addEventListener('abort', () => resolve(), { once: true });
      }),
    ]);
  };

  let completed = 0;
  let firstIteration = true;
  try {
    while (!stopped && (stopAfter === undefined || completed < stopAfter)) {
      if (!runImmediately || !firstIteration) {
        await sleepUntilNextTick();
        if (stopped) break;
      }
      firstIteration = false;

      let fd: number;
      try {
        fd = fs.openSync(lockPath, 'wx');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        if (!lockIsStale(lockPath)) {
          logger?.warn?.('sanctions-oracle: previous sync still running; skipping this tick', {
            lockPath,
          });
          completed += 1;
          continue;
        }
        fs.unlinkSync(lockPath);
        fd = fs.openSync(lockPath, 'wx');
      }

      try {
        fs.writeSync(fd, String(process.pid));
        logger?.info?.('sanctions-oracle: scheduled sync starting', { lockPath });
        try {
          await run();
        } catch (error) {
          logger?.error?.('sanctions-oracle: scheduled sync failed', {
            error: error instanceof Error ? error.message : String(error),
          });
        }
        completed += 1;
      } finally {
        fs.closeSync(fd);
        try {
          fs.unlinkSync(lockPath);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
            logger?.warn?.('sanctions-oracle: could not remove scheduler lock', {
              lockPath,
              error: error instanceof Error ? error.message : String(error),
            });
          }
        }
      }
    }
    if (stopped) {
      logger?.info?.('sanctions-oracle: scheduler stopped; lock released', { lockPath });
    }
  } finally {
    signal?.removeEventListener('abort', onAbort);
  }
}
