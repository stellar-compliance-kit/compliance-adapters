/**
 * Copyright (c) 2026 stellar-compliance-kit
 * SPDX-License-Identifier: MIT
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { parseDuration, runScheduler } from '../src/scheduler';

describe('scheduler mode', () => {
  let dir: string;
  let lockPath: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sanctions-scheduler-'));
    lockPath = path.join(dir, 'sync.lock');
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('parses durations', () => {
    expect(parseDuration('15m')).toBe(900_000);
    expect(parseDuration('30s')).toBe(30_000);
    expect(() => parseDuration('nope')).toThrow(/Invalid duration/);
  });

  it('runs the job and releases the lock', async () => {
    const run = jest.fn(async () => {});
    await runScheduler({
      everyMs: 1000,
      jitterMs: 500,
      lockPath,
      random: () => 0.5,
      sleep: async () => {},
      stopAfter: 2,
      run,
    });
    expect(run).toHaveBeenCalledTimes(2);
    expect(fs.existsSync(lockPath)).toBe(false);
  });

  it('skips a tick when another process holds the lock', async () => {
    fs.writeFileSync(lockPath, String(process.pid));
    const run = jest.fn(async () => {});
    await runScheduler({
      everyMs: 1000,
      lockPath,
      sleep: async () => {},
      stopAfter: 1,
      run,
    });
    expect(run).not.toHaveBeenCalled();
    expect(fs.readFileSync(lockPath, 'utf8')).toBe(String(process.pid));
  });
});

describe('scheduler startup and shutdown', () => {
  let dir: string;
  let lockPath: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sanctions-scheduler-'));
    lockPath = path.join(dir, 'sync.lock');
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('runs the first sync immediately when runImmediately is set', async () => {
    const run = jest.fn(async () => {});
    const sleep = jest.fn(async () => {});
    await runScheduler({
      everyMs: 1000,
      lockPath,
      runImmediately: true,
      sleep,
      stopAfter: 1,
      run,
    });
    expect(run).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
    expect(fs.existsSync(lockPath)).toBe(false);
  });

  it('still waits a full interval first when runImmediately is not set', async () => {
    const run = jest.fn(async () => {});
    const sleep = jest.fn(async () => {});
    await runScheduler({
      everyMs: 1000,
      lockPath,
      sleep,
      stopAfter: 1,
      run,
    });
    expect(sleep).toHaveBeenCalledTimes(1);
    expect(sleep).toHaveBeenCalledWith(1000);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('stops sleeping and resolves when the abort signal fires', async () => {
    const controller = new AbortController();
    const run = jest.fn(async () => {});
    // An injected sleep that never resolves proves shutdown is driven by the
    // signal race, not by the interval sleep completing.
    const never = new Promise<void>(() => {});
    const scheduler = runScheduler({
      everyMs: 60_000,
      lockPath,
      sleep: () => never,
      signal: controller.signal,
      run,
    });
    controller.abort();
    await scheduler;
    expect(run).not.toHaveBeenCalled();
    expect(fs.existsSync(lockPath)).toBe(false);
  });

  it('finishes an in-flight run and releases the lock on abort', async () => {
    const controller = new AbortController();
    const run = jest.fn(async () => {
      controller.abort();
    });
    await runScheduler({
      everyMs: 60_000,
      lockPath,
      runImmediately: true,
      sleep: async () => {},
      signal: controller.signal,
      stopAfter: 5,
      run,
    });
    expect(run).toHaveBeenCalledTimes(1);
    expect(fs.existsSync(lockPath)).toBe(false);
  });
});
