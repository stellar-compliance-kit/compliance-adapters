/**
 * Copyright (c) 2026 stellar-compliance-kit
 * SPDX-License-Identifier: MIT
 */

import { Keypair, StellarToml } from '@stellar/stellar-sdk';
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

  describe('createClientDomainTomlResolver timeout and key validation (Issue #1206)', () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('passes timeoutMs (default 5000ms and custom) to StellarToml.Resolver.resolve and returns a valid public key', async () => {
      const validKey = Keypair.random().publicKey();
      const spy = jest
        .spyOn(StellarToml.Resolver, 'resolve')
        .mockResolvedValue({ SIGNING_KEY: validKey });

      const defaultResolver = createClientDomainTomlResolver();
      expect(await defaultResolver('wallet.example.com')).toBe(validKey);
      expect(spy).toHaveBeenLastCalledWith('wallet.example.com', { timeout: 5000 });

      const customResolver = createClientDomainTomlResolver({ timeoutMs: 1500 });
      expect(await customResolver('wallet.example.com')).toBe(validKey);
      expect(spy).toHaveBeenLastCalledWith('wallet.example.com', { timeout: 1500 });
    });

    it('propagates timeout errors from StellarToml.Resolver.resolve', async () => {
      jest
        .spyOn(StellarToml.Resolver, 'resolve')
        .mockRejectedValue(new Error('timeout of 1000ms exceeded'));

      const resolver = createClientDomainTomlResolver({ timeoutMs: 1000 });
      await expect(resolver('slow.example.com')).rejects.toThrow(/timeout of 1000ms exceeded/);
    });

    it('rejects malformed or missing SIGNING_KEY values', async () => {
      const spy = jest.spyOn(StellarToml.Resolver, 'resolve');
      const resolver = createClientDomainTomlResolver();

      // Typo / invalid checksum
      spy.mockResolvedValueOnce({ SIGNING_KEY: 'GNOTAVALIDSTELLARKEY' });
      await expect(resolver('typo.example.com')).rejects.toThrow(/invalid SIGNING_KEY/i);

      // Secret key accidentally published instead of public key
      spy.mockResolvedValueOnce({ SIGNING_KEY: Keypair.random().secret() });
      await expect(resolver('leaked.example.com')).rejects.toThrow(/invalid SIGNING_KEY/i);

      // Missing SIGNING_KEY
      spy.mockResolvedValueOnce({});
      await expect(resolver('empty.example.com')).rejects.toThrow(/no SIGNING_KEY/i);
    });

    it('validates timeoutMs at construction time', () => {
      expect(() => createClientDomainTomlResolver({ timeoutMs: 0 })).toThrow(/timeoutMs/);
      expect(() => createClientDomainTomlResolver({ timeoutMs: -500 })).toThrow(/timeoutMs/);
      expect(() => createClientDomainTomlResolver({ timeoutMs: Number.NaN })).toThrow(/timeoutMs/);
      expect(() => createClientDomainTomlResolver({ timeoutMs: Number.POSITIVE_INFINITY })).toThrow(
        /timeoutMs/,
      );
    });
  });
});
