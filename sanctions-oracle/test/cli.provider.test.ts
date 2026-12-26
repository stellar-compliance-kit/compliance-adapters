/**
 * Copyright (c) 2026 stellar-compliance-kit
 * SPDX-License-Identifier: MIT
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Keypair, StrKey } from '@stellar/stellar-sdk';
import { MOCK_FLAGGED_ADDRESSES } from '../src/mockProvider';
import { parseArgs, runCli } from '../src/sync';

describe('CLI provider selection (issue #1274)', () => {
  let tmpDir: string;
  let originalExitCode: NodeJS.Process['exitCode'];
  let originalConsoleLog: typeof console.log;
  let originalConsoleInfo: typeof console.info;
  let originalConsoleError: typeof console.error;
  let consoleLogs: string[];
  let consoleInfos: string[];
  let consoleErrors: string[];

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sanctions-provider-'));
    originalExitCode = process.exitCode;
    process.exitCode = undefined;
    originalConsoleLog = console.log;
    originalConsoleInfo = console.info;
    originalConsoleError = console.error;
    consoleLogs = [];
    consoleInfos = [];
    consoleErrors = [];
    console.log = jest.fn((...args: unknown[]) => {
      consoleLogs.push(args.map(String).join(' '));
    });
    console.info = jest.fn((...args: unknown[]) => {
      consoleInfos.push(args.map(String).join(' '));
    });
    console.error = jest.fn((...args: unknown[]) => {
      consoleErrors.push(args.map(String).join(' '));
    });
  });

  afterEach(() => {
    process.exitCode = originalExitCode;
    console.log = originalConsoleLog;
    console.info = originalConsoleInfo;
    console.error = originalConsoleError;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  function writeAddresses(addresses: string[]): string {
    const file = path.join(tmpDir, 'addresses.json');
    fs.writeFileSync(file, JSON.stringify(addresses));
    return file;
  }

  it('parses the explicit --mock flag', () => {
    expect(parseArgs(['--mock']).mock).toBe(true);
    expect(parseArgs([]).mock).toBeUndefined();
  });

  it('rejects a live sync with no provider selected', async () => {
    const addressesPath = writeAddresses([Keypair.random().publicKey()]);

    await runCli(['--addresses', addressesPath]);

    expect(process.exitCode).toBe(1);
    expect(consoleErrors.join('\n')).toContain('no provider selected');
  });

  it('prints the active provider at startup for a dry run', async () => {
    const addressesPath = writeAddresses([Object.keys(MOCK_FLAGGED_ADDRESSES)[0]]);

    await runCli(['--addresses', addressesPath, '--dry-run']);

    expect(consoleInfos.join('\n')).toContain('active provider: mock');
    expect(process.exitCode).not.toBe(1);
  });

  it('allows the mock provider in a live sync behind --mock', async () => {
    const addressesPath = writeAddresses([Keypair.random().publicKey()]);

    await runCli([
      '--addresses',
      addressesPath,
      '--mock',
      '--contract-id',
      StrKey.encodeContract(Buffer.alloc(32, 1)),
      '--rpc-url',
      'http://localhost:8000',
      '--network-passphrase',
      'Test SDF Network ; September 2015',
      '--secret-key',
      Keypair.random().secret(),
    ]);

    expect(consoleErrors.join('\n')).not.toContain('no provider selected');
    expect(consoleInfos.join('\n')).toContain('active provider: mock');
    expect(consoleLogs.join('\n')).toContain('"dryRun": false');
    expect(process.exitCode).not.toBe(1);
  });
});
