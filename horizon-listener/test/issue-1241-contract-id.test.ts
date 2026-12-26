import { Contract, nativeToScVal, rpc } from '@stellar/stellar-sdk';
import { RpcEventSource } from '../src/eventSource';

describe('RpcEventSource contractId normalization (issue #1241)', () => {
  const CONTRACT_ID = 'CA3D5KRYM6CB7OWQ6TWYRR3Z4T7GNZLKERYNZGGA5SOAOPIFY6YQGAXE';

  function rawRpcEvent(contractId: string) {
    return {
      id: '0000000000000000100-0000000000000000001',
      type: 'contract',
      contractId,
      ledger: 100,
      ledgerClosedAt: '2026-12-16T00:00:00Z',
      transactionIndex: 1,
      operationIndex: 0,
      inSuccessfulContractCall: true,
      txHash: 'a'.repeat(64),
      topic: [nativeToScVal('transfer', { type: 'symbol' }).toXDR('base64')],
      value: nativeToScVal(42, { type: 'u32' }).toXDR('base64'),
    };
  }

  it('converts a Contract object from real SDK parser output to a string', async () => {
    const parsed = rpc.parseRawEvents({
      latestLedger: 1000,
      oldestLedger: 1,
      latestLedgerCloseTime: '2026-12-16T00:00:00Z',
      oldestLedgerCloseTime: '2026-12-15T00:00:00Z',
      cursor: '100-1',
      events: [rawRpcEvent(CONTRACT_ID)],
    } as Parameters<typeof rpc.parseRawEvents>[0]);

    // The SDK parser returns a Contract instance, not a string.
    expect(parsed.events[0].contractId).toBeInstanceOf(Contract);

    const mockServer = { getEvents: jest.fn(() => Promise.resolve(parsed)) };
    const source = new RpcEventSource({
      startLedger: 1000,
      rpcUrl: 'http://localhost:8000',
      networkPassphrase: 'Test SDF Network ; September 2015',
      contractIds: [CONTRACT_ID],
    });
    (source as any).servers.set(source.activeRpcUrl, mockServer);

    const result = await source.getEvents(undefined);

    expect(result.events).toHaveLength(1);
    expect(result.events[0].contractId).toBe(CONTRACT_ID);
    expect(typeof result.events[0].contractId).toBe('string');
    expect(JSON.parse(JSON.stringify(result.events[0])).contractId).toBe(CONTRACT_ID);
  });

  it('keeps a string contractId unchanged', async () => {
    const mockServer = {
      getEvents: jest.fn(() =>
        Promise.resolve({
          events: [{ id: 'evt-1', contractId: CONTRACT_ID, ledger: 100, topic: [], value: '' }],
          cursor: '100-1',
        }),
      ),
    };
    const source = new RpcEventSource({
      startLedger: 1000,
      rpcUrl: 'http://localhost:8000',
      networkPassphrase: 'Test SDF Network ; September 2015',
      contractIds: [CONTRACT_ID],
    });
    (source as any).servers.set(source.activeRpcUrl, mockServer);

    const result = await source.getEvents(undefined);

    expect(result.events[0].contractId).toBe(CONTRACT_ID);
    expect(typeof result.events[0].contractId).toBe('string');
  });
});
