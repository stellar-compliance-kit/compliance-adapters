import { Account, Keypair } from '@stellar/stellar-sdk';

const mockGetAccount = jest.fn();
const mockPrepareTransaction = jest.fn();
const mockSendTransaction = jest.fn();
const mockGetTransaction = jest.fn();

jest.mock('@stellar/stellar-sdk', () => {
  const actual = jest.requireActual('@stellar/stellar-sdk');
  return {
    ...actual,
    rpc: {
      ...actual.rpc,
      Server: jest.fn().mockImplementation(() => ({
        getAccount: mockGetAccount,
        prepareTransaction: mockPrepareTransaction,
        sendTransaction: mockSendTransaction,
        getTransaction: mockGetTransaction,
      })),
    },
  };
});

// Imported after the mock so `createRpcDenylistWriter` picks up the mocked rpc.Server.
import { createRpcDenylistWriter } from '../src/sync';

const SOURCE_KEYPAIR = Keypair.random();
const TARGET_ADDRESS = Keypair.random().publicKey();

describe('createRpcDenylistWriter', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockGetAccount.mockResolvedValue(new Account(SOURCE_KEYPAIR.publicKey(), '1'));
    // The mock stands in for simulation; hand back the built (unsigned) tx unchanged.
    mockPrepareTransaction.mockImplementation(async (tx) => tx);
    // Default: transaction is confirmed successfully on first poll.
    mockGetTransaction.mockResolvedValue({ status: 'SUCCESS' });
  });

  function makeWriter(overrides: Partial<Parameters<typeof createRpcDenylistWriter>[0]> = {}) {
    return createRpcDenylistWriter({
      rpcUrl: 'http://localhost:8000',
      networkPassphrase: 'Test SDF Network ; September 2015',
      contractId: 'CAAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQC526',
      sourceKeypair: SOURCE_KEYPAIR,
      maxRetries: 3,
      backoffOptions: { baseMs: 1, maxMs: 1, jitter: false },
      confirmationPollIntervalMs: 1,
      ...overrides,
    });
  }

  describe('addToDenylist', () => {
    it('retries sendTransaction on transient failure and eventually succeeds', async () => {
      mockSendTransaction
        .mockRejectedValueOnce(new Error('rpc timeout'))
        .mockResolvedValueOnce({ hash: 'txhash-1', status: 'PENDING' });

      const writer = makeWriter();
      const result = await writer.addToDenylist(TARGET_ADDRESS);

      expect(result).toEqual({ hash: 'txhash-1' });
      expect(mockSendTransaction).toHaveBeenCalledTimes(2);
      expect(mockGetTransaction).toHaveBeenCalledWith('txhash-1');
    });

    it('throws after exhausting all retry attempts', async () => {
      mockSendTransaction.mockRejectedValue(new Error('rpc down'));

      const writer = makeWriter({ maxRetries: 2 });
      await expect(writer.addToDenylist(TARGET_ADDRESS)).rejects.toThrow(
        /Failed to send transaction after 2 attempts/,
      );
      expect(mockSendTransaction).toHaveBeenCalledTimes(2);
    });

    it('throws when sendTransaction returns ERROR status', async () => {
      mockSendTransaction.mockResolvedValue({ hash: 'txhash-err', status: 'ERROR' });

      const writer = makeWriter({ maxRetries: 1 });
      await expect(writer.addToDenylist(TARGET_ADDRESS)).rejects.toThrow(
        /Transaction rejected by RPC with status ERROR/,
      );
      // No confirmation polling should happen when submission itself is rejected.
      expect(mockGetTransaction).not.toHaveBeenCalled();
    });

    it('throws when sendTransaction returns TRY_AGAIN_LATER status', async () => {
      mockSendTransaction.mockResolvedValue({ hash: 'txhash-tal', status: 'TRY_AGAIN_LATER' });

      const writer = makeWriter({ maxRetries: 1 });
      await expect(writer.addToDenylist(TARGET_ADDRESS)).rejects.toThrow(
        /Transaction rejected by RPC with status TRY_AGAIN_LATER/,
      );
      expect(mockGetTransaction).not.toHaveBeenCalled();
    });

    it('accepts DUPLICATE status (re-submission of an already-known transaction)', async () => {
      mockSendTransaction.mockResolvedValue({ hash: 'txhash-dup', status: 'DUPLICATE' });

      const writer = makeWriter();
      const result = await writer.addToDenylist(TARGET_ADDRESS);

      expect(result).toEqual({ hash: 'txhash-dup' });
      expect(mockGetTransaction).toHaveBeenCalledWith('txhash-dup');
    });

    it('polls getTransaction until the transaction is confirmed', async () => {
      mockSendTransaction.mockResolvedValue({ hash: 'txhash-poll', status: 'PENDING' });
      mockGetTransaction
        .mockResolvedValueOnce({ status: 'NOT_FOUND' })
        .mockResolvedValueOnce({ status: 'NOT_FOUND' })
        .mockResolvedValueOnce({ status: 'SUCCESS' });

      const writer = makeWriter();
      const result = await writer.addToDenylist(TARGET_ADDRESS);

      expect(result).toEqual({ hash: 'txhash-poll' });
      expect(mockGetTransaction).toHaveBeenCalledTimes(3);
    });

    it('throws when the confirmed transaction has FAILED status', async () => {
      mockSendTransaction.mockResolvedValue({ hash: 'txhash-fail', status: 'PENDING' });
      mockGetTransaction.mockResolvedValue({ status: 'FAILED', resultXdr: 'AAAA' });

      const writer = makeWriter();
      await expect(writer.addToDenylist(TARGET_ADDRESS)).rejects.toThrow(
        /Transaction txhash-fail failed on-chain/,
      );
    });

    it('throws when getTransaction never confirms within the poll limit', async () => {
      mockSendTransaction.mockResolvedValue({ hash: 'txhash-timeout', status: 'PENDING' });
      mockGetTransaction.mockResolvedValue({ status: 'NOT_FOUND' });

      const writer = makeWriter();
      await expect(writer.addToDenylist(TARGET_ADDRESS)).rejects.toThrow(/was not confirmed after/);
    });
  });

  describe('addToDenylistWithSource', () => {
    it('retries sendTransaction on transient failure just like addToDenylist', async () => {
      mockSendTransaction
        .mockRejectedValueOnce(new Error('rpc timeout'))
        .mockResolvedValueOnce({ hash: 'txhash-2', status: 'PENDING' });

      const auditLogger = jest.fn();
      const writer = makeWriter({ auditLogger });

      const result = await writer.addToDenylistWithSource!(TARGET_ADDRESS, 'OFAC-SDN');

      expect(result.hash).toBe('txhash-2');
      expect(mockSendTransaction).toHaveBeenCalledTimes(2);
      expect(auditLogger).toHaveBeenCalledWith(
        expect.objectContaining({
          address: TARGET_ADDRESS,
          source: 'OFAC-SDN',
          txHash: 'txhash-2',
        }),
      );
    });

    it('throws after exhausting all retry attempts and never invokes the audit logger', async () => {
      mockSendTransaction.mockRejectedValue(new Error('rpc down'));

      const auditLogger = jest.fn();
      const writer = makeWriter({ maxRetries: 2, auditLogger });

      await expect(writer.addToDenylistWithSource!(TARGET_ADDRESS, 'OFAC-SDN')).rejects.toThrow(
        /Failed to send transaction after 2 attempts/,
      );
      expect(mockSendTransaction).toHaveBeenCalledTimes(2);
      expect(auditLogger).not.toHaveBeenCalled();
    });

    it('does not fail the write when the on-chain send succeeded but the audit logger rejects', async () => {
      mockSendTransaction.mockResolvedValue({ hash: 'txhash-3', status: 'PENDING' });

      const auditLogger = jest.fn().mockRejectedValue(new Error('audit db unreachable'));
      const writer = makeWriter({ auditLogger });

      const result = await writer.addToDenylistWithSource!(TARGET_ADDRESS, 'OFAC-SDN');

      expect(result.hash).toBe('txhash-3');
      expect(auditLogger).toHaveBeenCalledTimes(1);
    });

    it('reports the audit logger failure through the injected logger instead of throwing', async () => {
      mockSendTransaction.mockResolvedValue({ hash: 'txhash-4', status: 'PENDING' });

      const auditLogger = jest.fn().mockRejectedValue(new Error('audit db unreachable'));
      const logger = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
      const writer = makeWriter({ auditLogger, logger });

      await writer.addToDenylistWithSource!(TARGET_ADDRESS, 'OFAC-SDN');

      expect(logger.error).toHaveBeenCalledWith(
        expect.stringContaining('audit logger failed'),
        expect.objectContaining({ address: TARGET_ADDRESS, txHash: 'txhash-4' }),
      );
    });

    it('does not invoke audit logger when confirmed transaction FAILED on-chain', async () => {
      mockSendTransaction.mockResolvedValue({ hash: 'txhash-5', status: 'PENDING' });
      mockGetTransaction.mockResolvedValue({ status: 'FAILED', resultXdr: '' });

      const auditLogger = jest.fn();
      const writer = makeWriter({ auditLogger });

      await expect(writer.addToDenylistWithSource!(TARGET_ADDRESS, 'OFAC-SDN')).rejects.toThrow(
        /failed on-chain/,
      );
      expect(auditLogger).not.toHaveBeenCalled();
    });
  });
});
