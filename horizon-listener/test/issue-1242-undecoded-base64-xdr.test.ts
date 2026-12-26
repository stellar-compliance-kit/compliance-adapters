import { nativeToScVal, rpc, xdr } from '@stellar/stellar-sdk';
import { RpcEventSource } from '../src/eventSource';

describe('RpcEventSource default decode mode (issue #1242)', () => {
  const CONTRACT_ID = 'CA3D5KRYM6CB7OWQ6TWYRR3Z4T7GNZLKERYNZGGA5SOAOPIFY6YQGAXE';

  function makeSource(mockResponse: unknown): RpcEventSource {
    const mockServer = { getEvents: jest.fn(() => Promise.resolve(mockResponse)) };
    const source = new RpcEventSource({
      startLedger: 1000,
      rpcUrl: 'http://localhost:8000',
      networkPassphrase: 'Test SDF Network ; September 2015',
      contractIds: [CONTRACT_ID],
    });
    (source as any).servers.set(source.activeRpcUrl, mockServer);
    return source;
  }

  it('serialises real SDK parser ScVals as base64 XDR strings', async () => {
    const topicScVal = nativeToScVal('transfer', { type: 'symbol' });
    const valueScVal = xdr.ScVal.scvMap([
      new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol('amount'), val: xdr.ScVal.scvU32(42) }),
    ]);

    const parsed = rpc.parseRawEvents({
      latestLedger: 1000,
      oldestLedger: 1,
      latestLedgerCloseTime: '2026-12-16T00:00:00Z',
      oldestLedgerCloseTime: '2026-12-15T00:00:00Z',
      cursor: '100-1',
      events: [
        {
          id: '100-1',
          type: 'contract',
          contractId: CONTRACT_ID,
          ledger: 100,
          ledgerClosedAt: '2026-12-16T00:00:00Z',
          transactionIndex: 1,
          operationIndex: 0,
          inSuccessfulContractCall: true,
          txHash: 'a'.repeat(64),
          topic: [topicScVal.toXDR('base64')],
          value: valueScVal.toXDR('base64'),
        },
      ],
    } as Parameters<typeof rpc.parseRawEvents>[0]);

    const source = makeSource(parsed);
    const result = await source.getEvents(undefined);

    expect(result.events).toHaveLength(1);
    expect(result.events[0].topic).toEqual([topicScVal.toXDR('base64')]);
    expect(result.events[0].value).toBe(valueScVal.toXDR('base64'));
    expect(typeof result.events[0].value).toBe('string');

    const json = JSON.stringify(result.events[0]);
    expect(json).not.toContain('[object Object]');
    expect(json).not.toContain('_switch');
    expect(json).not.toContain('_arm');
    expect(json).not.toContain('_value');
  });

  it('keeps already-serialised string topics and values unchanged', async () => {
    const source = makeSource({
      events: [
        {
          id: 'evt-1',
          contractId: CONTRACT_ID,
          ledger: 100,
          topic: ['raw-topic'],
          value: 'raw-value',
        },
      ],
      cursor: '100-1',
    });

    const result = await source.getEvents(undefined);

    expect(result.events[0].topic).toEqual(['raw-topic']);
    expect(result.events[0].value).toBe('raw-value');
  });
});
