/**
 * Copyright (c) 2026 stellar-compliance-kit
 * SPDX-License-Identifier: MIT
 */

/**
 * Issue #1275: persist the provider result cache between CLI runs.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Keypair } from '@stellar/stellar-sdk';
import {
  ProviderResultCache,
  parseArgs,
  runCli,
  syncSanctionsToDenylist,
  type DenylistWriter,
} from '../src/sync';
import type { SanctionsProvider } from '../src/SanctionsProvider';

const ADDRESS = Keypair.random().publicKey();

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'sanctions-cache-test-'));
}

function makeFakeWriter(): DenylistWriter {
  return { addToDenylist: jest.fn().mockResolvedValue({ hash: 'fakehash' }) };
}

describe('ProviderResultCache persistence (issue #1275)', () => {
  it('persists entries to a file and loads them in a new instance', async () => {
    const filePath = path.join(tempDir(), 'cache.json');
    const now = 1_000_000;
    const first = new ProviderResultCache(60_000, undefined, {
      filePath,
      now: () => now,
    });
    first.set(ADDRESS, { flagged: true, source: 'test-provider', score: 95 });

    await first.save();

    const second = new ProviderResultCache(60_000, undefined, {
      filePath,
      now: () => now + 1_000,
    });
    expect(second.get(ADDRESS)).toEqual({ flagged: true, source: 'test-provider', score: 95 });
  });

  it('ignores expired entries when loading from a file', async () => {
    const filePath = path.join(tempDir(), 'cache.json');
    const now = 1_000_000;
    const first = new ProviderResultCache(1_000, undefined, {
      filePath,
      now: () => now,
    });
    first.set(ADDRESS, { flagged: true, source: 'test-provider' });
    await first.save();

    const second = new ProviderResultCache(1_000, undefined, {
      filePath,
      now: () => now + 5_000,
    });
    expect(second.get(ADDRESS)).toBeUndefined();
  });

  it('ignores a corrupt cache file with a warning', () => {
    const filePath = path.join(tempDir(), 'cache.json');
    fs.writeFileSync(filePath, '{ this is not valid json', 'utf8');
    const warnings: string[] = [];

    const cache = new ProviderResultCache(60_000, undefined, {
      filePath,
      onWarning: (message) => warnings.push(message),
    });

    expect(cache.get(ADDRESS)).toBeUndefined();
    expect(warnings.join('\n')).toContain('corrupt');
    expect(warnings.join('\n')).toContain(filePath);
  });

  it('ignores a cache file with an unexpected shape with a warning', () => {
    const filePath = path.join(tempDir(), 'cache.json');
    fs.writeFileSync(filePath, JSON.stringify({ [ADDRESS]: { nope: true } }), 'utf8');
    const warnings: string[] = [];

    const cache = new ProviderResultCache(60_000, undefined, {
      filePath,
      onWarning: (message) => warnings.push(message),
    });

    expect(cache.get(ADDRESS)).toBeUndefined();
    expect(warnings.join('\n')).toContain('corrupt');
  });

  it('a second run makes no provider calls within the TTL', async () => {
    const filePath = path.join(tempDir(), 'cache.json');
    const provider: SanctionsProvider = {
      checkAddress: jest.fn(async () => ({ flagged: true, source: 'test-provider' })),
    };

    const firstCache = new ProviderResultCache(60_000, undefined, { filePath });
    await syncSanctionsToDenylist({
      provider,
      addresses: [ADDRESS],
      writer: makeFakeWriter(),
      dryRun: true,
      cache: firstCache,
    });
    await firstCache.save();

    (provider.checkAddress as jest.Mock).mockClear();

    const secondCache = new ProviderResultCache(60_000, undefined, { filePath });
    const result = await syncSanctionsToDenylist({
      provider,
      addresses: [ADDRESS],
      writer: makeFakeWriter(),
      dryRun: true,
      cache: secondCache,
    });

    expect(provider.checkAddress).not.toHaveBeenCalled();
    expect(result.flagged).toEqual([ADDRESS]);
  });
});

describe('--cache-file CLI flag (issue #1275)', () => {
  it('parses --cache-file', () => {
    expect(parseArgs(['--cache-file', '/tmp/cache.json']).cacheFilePath).toBe('/tmp/cache.json');
  });

  it('reuses persisted results on a second CLI run within the TTL', async () => {
    const dir = tempDir();
    const addressesPath = path.join(dir, 'addresses.json');
    const cachePath = path.join(dir, 'cache.json');
    const firstCsvPath = path.join(dir, 'first.csv');
    const secondCsvPath = path.join(dir, 'second.csv');
    fs.writeFileSync(addressesPath, JSON.stringify([ADDRESS]));
    fs.writeFileSync(firstCsvPath, `address,source\n${ADDRESS},ofac-sdn\n`);
    fs.writeFileSync(secondCsvPath, 'address,source\n');

    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    const infoSpy = jest.spyOn(console, 'info').mockImplementation(() => undefined);
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const originalExitCode = process.exitCode;
    try {
      await runCli([
        '--addresses',
        addressesPath,
        '--csv',
        firstCsvPath,
        '--dry-run',
        '--cache-file',
        cachePath,
      ]);
      expect(fs.existsSync(cachePath)).toBe(true);

      await runCli([
        '--addresses',
        addressesPath,
        '--csv',
        secondCsvPath,
        '--dry-run',
        '--cache-file',
        cachePath,
      ]);

      const payloads = logSpy.mock.calls
        .map(([value]) => value as string)
        .filter((value) => value.startsWith('{'))
        .map((value) => JSON.parse(value));
      const secondResult = payloads[payloads.length - 1];
      expect(secondResult.flagged).toEqual([ADDRESS]);
    } finally {
      logSpy.mockRestore();
      infoSpy.mockRestore();
      errorSpy.mockRestore();
      process.exitCode = originalExitCode;
    }
  });

  it('warns and continues when --cache-file points at a corrupt file', async () => {
    const dir = tempDir();
    const addressesPath = path.join(dir, 'addresses.json');
    const cachePath = path.join(dir, 'cache.json');
    fs.writeFileSync(addressesPath, JSON.stringify([ADDRESS]));
    fs.writeFileSync(cachePath, 'not json', 'utf8');

    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    const infoSpy = jest.spyOn(console, 'info').mockImplementation(() => undefined);
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const originalExitCode = process.exitCode;
    try {
      await runCli(['--addresses', addressesPath, '--dry-run', '--cache-file', cachePath]);

      expect(process.exitCode).toBeUndefined();
      const warnings = warnSpy.mock.calls.map((call) => call.join(' ')).join('\n');
      expect(warnings).toContain('ignoring corrupt cache file');
      expect(warnings).toContain(cachePath);
    } finally {
      warnSpy.mockRestore();
      logSpy.mockRestore();
      infoSpy.mockRestore();
      errorSpy.mockRestore();
      process.exitCode = originalExitCode;
    }
  });
});
