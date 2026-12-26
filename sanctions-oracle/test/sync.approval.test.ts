/**
 * Copyright (c) 2026 stellar-compliance-kit
 * SPDX-License-Identifier: MIT
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Keypair, StrKey } from '@stellar/stellar-sdk';
import {
  EXIT_CODE_APPROVAL_REQUIRED,
  parseArgs,
  runCli,
  syncSanctionsToDenylist,
  DenylistWriter,
  SyncNotifier,
  SyncNotificationPayload,
} from '../src/sync';
import type { SanctionsProvider } from '../src/SanctionsProvider';

function makeWriter(): DenylistWriter & { addToDenylist: jest.Mock } {
  return {
    addToDenylist: jest.fn(async () => ({ hash: 'add' })),
  };
}

function tempFile(name: string, content: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sanctions-approval-test-'));
  const filePath = path.join(dir, name);
  fs.writeFileSync(filePath, content);
  return filePath;
}

describe('large sync approval threshold', () => {
  it('pauses with no writes when the proposed writes exceed the threshold', async () => {
    const addresses = Array.from({ length: 25 }, () => Keypair.random().publicKey());
    const provider: SanctionsProvider = {
      checkAddress: jest.fn(async () => ({ flagged: true, source: 'buggy-provider' })),
    };
    const writer = makeWriter();

    const result = await syncSanctionsToDenylist({
      provider,
      addresses,
      writer,
      maxAutoWrites: 10,
    });

    expect(result.approvalRequired).toBe(true);
    expect(result.approvalRequiredCount).toBe(25);
    expect(result.approvalThreshold).toBe(10);
    expect(result.written).toEqual([]);
    expect(writer.addToDenylist).not.toHaveBeenCalled();
  });

  it('writes normally when the threshold is not exceeded', async () => {
    const address = Keypair.random().publicKey();
    const writer = makeWriter();
    const result = await syncSanctionsToDenylist({
      provider: { checkAddress: async () => ({ flagged: true, source: 'ofac-sdn' }) },
      addresses: [address],
      writer,
      maxAutoWrites: 10,
    });

    expect(result.approvalRequired).toBeUndefined();
    expect(result.written).toEqual([address]);
    expect(writer.addToDenylist).toHaveBeenCalledTimes(1);
  });

  it('notifies with approval_required status when the threshold is exceeded', async () => {
    const addresses = Array.from({ length: 12 }, () => Keypair.random().publicKey());
    const provider: SanctionsProvider = {
      checkAddress: jest.fn(async () => ({ flagged: true, source: 'ofac-sdn' })),
    };
    const writer = makeWriter();
    const notify = jest.fn(async (_payload: SyncNotificationPayload) => undefined);
    const notifier: SyncNotifier = { notify };

    const result = await syncSanctionsToDenylist({
      provider,
      addresses,
      writer,
      maxAutoWrites: 5,
      notifier,
    });

    expect(result.approvalRequired).toBe(true);
    expect(notify).toHaveBeenCalledTimes(1);
    const payload = notify.mock.calls[0][0];
    expect(payload.status).toBe('approval_required');
    expect(payload.approvalRequired).toBe(true);
    expect(payload.approvalRequiredCount).toBe(12);
    expect(payload.approvalThreshold).toBe(5);
    expect(payload.added).toEqual([]);
    expect(writer.addToDenylist).not.toHaveBeenCalled();
  });

  it('exits with the dedicated approval code from the CLI', async () => {
    expect(parseArgs(['--approval-threshold', '1']).approvalThreshold).toBe(1);
    const addresses = [Keypair.random().publicKey(), Keypair.random().publicKey()];
    const addressesPath = tempFile('addresses.json', JSON.stringify(addresses));
    const csvPath = tempFile('list.csv', `address,source\n${addresses.join('\n')},ofac-sdn\n`);
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const originalExitCode = process.exitCode;
    try {
      await runCli([
        '--addresses',
        addressesPath,
        '--csv',
        csvPath,
        '--contract-id',
        StrKey.encodeContract(Buffer.alloc(32, 1)),
        '--rpc-url',
        'http://localhost:8000',
        '--network-passphrase',
        'Test SDF Network ; September 2015',
        '--secret-key',
        Keypair.random().secret(),
        '--approval-threshold',
        '1',
      ]);
      expect(process.exitCode).toBe(EXIT_CODE_APPROVAL_REQUIRED);
      const payload = JSON.parse(logSpy.mock.calls[logSpy.mock.calls.length - 1][0] as string);
      expect(payload.approvalRequired).toBe(true);
      expect(payload.written).toEqual([]);
    } finally {
      logSpy.mockRestore();
      errorSpy.mockRestore();
      process.exitCode = originalExitCode;
    }
  });

  it('issue #1267: re-screens every address after a completed checkpointed run', async () => {
    const addresses = [Keypair.random().publicKey(), Keypair.random().publicKey()];
    const csvPath = tempFile(
      'list.csv',
      `address,source\n${Keypair.random().publicKey()},ofac-sdn\n`,
    );
    const checkpointPath = path.join(path.dirname(csvPath), 'checkpoint.json');
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const originalExitCode = process.exitCode;
    const run = async () => {
      await runCli([
        '--addresses',
        tempFile('addresses.json', JSON.stringify(addresses)),
        '--csv',
        csvPath,
        '--contract-id',
        StrKey.encodeContract(Buffer.alloc(32, 1)),
        '--rpc-url',
        'http://localhost:8000',
        '--network-passphrase',
        'Test SDF Network ; September 2015',
        '--secret-key',
        Keypair.random().secret(),
        '--checkpoint',
        checkpointPath,
        // The persistent provider cache would replay the first run's results.
        '--no-cache',
        // Keeps the second run from submitting writes to the network.
        '--approval-threshold',
        '1',
      ]);
      return JSON.parse(logSpy.mock.calls[logSpy.mock.calls.length - 1][0] as string);
    };
    try {
      expect((await run()).flagged).toEqual([]);
      expect(JSON.parse(fs.readFileSync(checkpointPath, 'utf8'))).toEqual([]);

      fs.writeFileSync(
        csvPath,
        `address,source\n${addresses.map((address) => `${address},ofac-sdn`).join('\n')}\n`,
      );
      const second = await run();
      expect(second.skipped).toEqual([]);
      expect(second.flagged).toEqual(addresses);
    } finally {
      logSpy.mockRestore();
      errorSpy.mockRestore();
      process.exitCode = originalExitCode;
    }
  });
});
