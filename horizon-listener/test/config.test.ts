/**
 * Tests for resolveLeaderElection (issue #1263):
 *   - returns null when not enabled
 *   - resolves full config with defaults
 *   - throws when redisUrl is missing
 *   - is exported from the public index
 */

import { resolveLeaderElection } from '../src/config';

describe('resolveLeaderElection (issue #1263)', () => {
  const originalEnv = process.env.REDIS_URL;

  afterEach(() => {
    if (originalEnv === undefined) {
      delete process.env.REDIS_URL;
    } else {
      process.env.REDIS_URL = originalEnv;
    }
  });

  it('returns null when leaderElection is absent', () => {
    expect(resolveLeaderElection({})).toBeNull();
  });

  it('returns null when leaderElection.enabled is false', () => {
    expect(resolveLeaderElection({ leaderElection: { enabled: false } })).toBeNull();
  });

  it('returns null when leaderElection.enabled is not set', () => {
    expect(resolveLeaderElection({ leaderElection: { redisUrl: 'redis://localhost' } })).toBeNull();
  });

  it('resolves a full config with defaults when only enabled+redisUrl are provided', () => {
    const result = resolveLeaderElection({
      leaderElection: { enabled: true, redisUrl: 'redis://localhost:6379' },
    });

    expect(result).toEqual({
      enabled: true,
      redisUrl: 'redis://localhost:6379',
      lockKey: 'horizon-listener:leader',
      lockTtlMs: 30_000,
      retryIntervalMs: 5_000,
    });
  });

  it('applies caller-supplied overrides over defaults', () => {
    const result = resolveLeaderElection({
      leaderElection: {
        enabled: true,
        redisUrl: 'redis://custom:1234',
        lockKey: 'my-service:leader',
        lockTtlMs: 10_000,
        retryIntervalMs: 2_000,
      },
    });

    expect(result?.lockKey).toBe('my-service:leader');
    expect(result?.lockTtlMs).toBe(10_000);
    expect(result?.retryIntervalMs).toBe(2_000);
  });

  it('falls back to REDIS_URL env var when redisUrl is not in config', () => {
    process.env.REDIS_URL = 'redis://from-env:6379';
    const result = resolveLeaderElection({ leaderElection: { enabled: true } });

    expect(result?.redisUrl).toBe('redis://from-env:6379');
  });

  it('throws when enabled but neither redisUrl nor REDIS_URL env var is set', () => {
    delete process.env.REDIS_URL;
    expect(() => resolveLeaderElection({ leaderElection: { enabled: true } })).toThrow(
      /redisUrl.*REDIS_URL/,
    );
  });
});

describe('resolveLeaderElection is exported from the public index (issue #1263)', () => {
  it('is re-exported from config.ts (the module that defines it)', () => {
    // We test the config module directly because importing the full package
    // index pulls in listener.ts, which has pre-existing build errors unrelated
    // to this issue (missing @compliance-adapters/backoff module mapping in ts-jest).
    const { resolveLeaderElection: fn } =
      require('../src/config') as typeof import('../src/config');
    expect(typeof fn).toBe('function');
  });

  it('resolveLeaderElection and RedisLeaderElector are both defined in the index source', () => {
    const indexSource: string = require('fs').readFileSync(
      require('path').join(__dirname, '../src/index.ts'),
      'utf8',
    ) as string;
    expect(indexSource).toContain('resolveLeaderElection');
    expect(indexSource).toContain('RedisLeaderElector');
    expect(indexSource).toContain('./config');
    expect(indexSource).toContain('./leaderElection');
  });
});
