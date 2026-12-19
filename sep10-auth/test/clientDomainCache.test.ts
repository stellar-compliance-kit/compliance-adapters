/**
 * Copyright (c) 2026 stellar-compliance-kit
 * SPDX-License-Identifier: MIT
 */

import {
  createCachedClientSigningKeyResolver,
  createClientDomainTomlResolver,
} from '../src/clientDomainCache';

describe('client_domain signing key TTL cache (#993)', () => {
  it('serves repeat lookups from cache and counts hits/misses', async () => {
    const loader = jest.fn().mockResolvedValue('GABC');
    const increment = jest.fn();
    let clock = 1000;
    const cached = createCachedClientSigningKeyResolver(loader, {
      ttlMs: 100,
      now: () => clock,
      metrics: { increment },
    });

    expect(await cached('wallet.example')).toBe('GABC');
    expect(await cached('wallet.example')).toBe('GABC');
    expect(loader).toHaveBeenCalledTimes(1);
    expect(cached.getStats()).toEqual({ hits: 1, misses: 1, size: 1 });
    expect(increment).toHaveBeenNthCalledWith(1, 'miss');
    expect(increment).toHaveBeenNthCalledWith(2, 'hit');

    clock += 101;
    await cached('wallet.example');
    expect(loader).toHaveBeenCalledTimes(2);
    expect(cached.getStats().misses).toBe(2);
  });

  it('evicts the least-recently-used domain past maxSize', async () => {
    const loader = jest.fn(async (domain: string) => `key-${domain}`);
    const cached = createCachedClientSigningKeyResolver(loader, { maxSize: 2 });

    await cached('a.example');
    await cached('b.example');
    await cached('a.example'); // refresh a, so b is now oldest
    await cached('c.example');

    expect(cached.getStats().size).toBe(2);
    expect(await cached('b.example')).toBe('key-b.example'); // miss after eviction
    expect(loader).toHaveBeenCalledTimes(4);
    cached.clear();
    expect(cached.getStats().size).toBe(0);
  });

  it('does not cache failed lookups', async () => {
    const loader = jest.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue('GOK');
    const cached = createCachedClientSigningKeyResolver(loader);
    await expect(cached('wallet.example')).rejects.toThrow('offline');
    expect(await cached('wallet.example')).toBe('GOK');
    expect(loader).toHaveBeenCalledTimes(2);
  });

  it('validates options', () => {
    const loader = jest.fn();
    expect(() => createCachedClientSigningKeyResolver(loader, { ttlMs: -1 })).toThrow(/ttlMs/);
    expect(() => createCachedClientSigningKeyResolver(loader, { maxSize: 0 })).toThrow(/maxSize/);
  });

  it('provides a stellar.toml resolver helper', () => {
    expect(typeof createClientDomainTomlResolver()).toBe('function');
  });

  describe('in-flight deduplication (Issue #1205)', () => {
    it('deduplicates N concurrent cold lookups for the same domain into a single resolver call', async () => {
      let release!: (value: string) => void;
      const loader = jest.fn(
        () =>
          new Promise<string>((resolve) => {
            release = resolve;
          }),
      );
      const cached = createCachedClientSigningKeyResolver(loader, { ttlMs: 60_000 });

      const calls = Array.from({ length: 10 }, () => cached('wallet.example'));
      expect(loader).toHaveBeenCalledTimes(1);

      release('GSHAREDKEY');
      const results = await Promise.all(calls);
      expect(results).toEqual(Array(10).fill('GSHAREDKEY'));
      expect(loader).toHaveBeenCalledTimes(1);

      // Subsequent lookup is served from cache
      expect(await cached('wallet.example')).toBe('GSHAREDKEY');
      expect(loader).toHaveBeenCalledTimes(1);
    });

    it('deduplicates concurrent refreshes after TTL expiry without blocking different domains', async () => {
      let clock = 1000;
      const resolvers: Record<string, (v: string) => void> = {};
      const loader = jest.fn(
        (domain: string) =>
          new Promise<string>((resolve) => {
            resolvers[domain] = resolve;
          }),
      );
      const cached = createCachedClientSigningKeyResolver(loader, {
        ttlMs: 100,
        now: () => clock,
      });

      const p1 = cached('a.example');
      const p2 = cached('b.example');
      expect(loader).toHaveBeenCalledTimes(2);
      resolvers['a.example']('GA1');
      resolvers['b.example']('GB1');
      expect(await Promise.all([p1, p2])).toEqual(['GA1', 'GB1']);

      // Expire TTL and fire 5 concurrent lookups for a.example
      clock += 200;
      const burst = Array.from({ length: 5 }, () => cached('a.example'));
      expect(loader).toHaveBeenCalledTimes(3);
      resolvers['a.example']('GA2');
      expect(await Promise.all(burst)).toEqual(Array(5).fill('GA2'));
    });

    it('removes the in-flight entry on rejection so subsequent calls can retry', async () => {
      let fail!: (err: Error) => void;
      const loader = jest
        .fn()
        .mockImplementationOnce(
          () =>
            new Promise<string>((_, reject) => {
              fail = reject;
            }),
        )
        .mockResolvedValueOnce('GRECOVERED');
      const cached = createCachedClientSigningKeyResolver(loader);

      const c1 = cached('flaky.example');
      const c2 = cached('flaky.example');
      expect(loader).toHaveBeenCalledTimes(1);

      fail(new Error('upstream timeout'));
      await expect(Promise.all([c1, c2])).rejects.toThrow('upstream timeout');

      // Retry after settlement triggers a fresh resolver call and succeeds
      expect(await cached('flaky.example')).toBe('GRECOVERED');
      expect(loader).toHaveBeenCalledTimes(2);
    });
  });
});
