/**
 * Copyright (c) 2026 stellar-compliance-kit
 * SPDX-License-Identifier: MIT
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { MOCK_FLAGGED_ADDRESSES } from '../src/mockProvider';
import { runCli } from '../src/sync';

describe('CLI --notify-webhook precedence (issue #1276)', () => {
  const originalEnv = process.env.SANCTIONS_ORACLE_NOTIFY_WEBHOOK;
  let originalFetch: typeof global.fetch;
  let originalConsoleLog: typeof console.log;
  let originalConsoleInfo: typeof console.info;
  let originalConsoleError: typeof console.error;
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sanctions-notify-'));
    originalFetch = global.fetch;
    originalConsoleLog = console.log;
    originalConsoleInfo = console.info;
    originalConsoleError = console.error;
    console.log = jest.fn();
    console.info = jest.fn();
    console.error = jest.fn();
    global.fetch = jest.fn(
      async () => ({ ok: true, status: 200 }) as Response,
    ) as unknown as typeof fetch;
  });

  afterEach(() => {
    if (originalEnv === undefined) {
      delete process.env.SANCTIONS_ORACLE_NOTIFY_WEBHOOK;
    } else {
      process.env.SANCTIONS_ORACLE_NOTIFY_WEBHOOK = originalEnv;
    }
    global.fetch = originalFetch;
    console.log = originalConsoleLog;
    console.info = originalConsoleInfo;
    console.error = originalConsoleError;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('uses the explicit flag when both the flag and the env var are set', async () => {
    process.env.SANCTIONS_ORACLE_NOTIFY_WEBHOOK = 'https://env.example.test/hook';
    const addressesPath = path.join(tmpDir, 'addresses.json');
    fs.writeFileSync(addressesPath, JSON.stringify([Object.keys(MOCK_FLAGGED_ADDRESSES)[0]]));

    await runCli([
      '--addresses',
      addressesPath,
      '--dry-run',
      '--notify-webhook',
      'https://flag.example.test/hook',
    ]);

    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect((global.fetch as jest.Mock).mock.calls[0][0]).toBe('https://flag.example.test/hook');
  });

  it('falls back to the env var when the flag is not set', async () => {
    process.env.SANCTIONS_ORACLE_NOTIFY_WEBHOOK = 'https://env.example.test/hook';
    const addressesPath = path.join(tmpDir, 'addresses.json');
    fs.writeFileSync(addressesPath, JSON.stringify([Object.keys(MOCK_FLAGGED_ADDRESSES)[0]]));

    await runCli(['--addresses', addressesPath, '--dry-run']);

    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect((global.fetch as jest.Mock).mock.calls[0][0]).toBe('https://env.example.test/hook');
  });
});
