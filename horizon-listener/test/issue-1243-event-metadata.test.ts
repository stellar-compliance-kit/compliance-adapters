import { nativeToScVal, rpc } from '@stellar/stellar-sdk';
import { RpcEventSource } from '../src/eventSource';
import { HorizonEventSource } from '../src/horizonEventSource';

describe('RawContractEvent metadata (issue #1243)', () => {
  const CONTRACT_ID = 'CA3D5KRYM6CB7OWQ6TWYRR3Z4T7GNZLKERYNZGGA5SOAOPIFY6YQGAXE';
  const TX_HASH = 'b'.repeat(64);
  const LEDGER_CLOSED_AT = '2026-12-16T12:34:56Z';

  it('RpcEventSource preserves txHash and ledgerClosedAt from the RPC response', async () => {
    const parsed = rpc.parseRawEvents({
      latestLedger: 1000,
      oldestLedger: 1,
      latestLedgerCloseTime: LEDGER_CLOSED_AT,
      oldestLedgerCloseTime: '2026-12-15T00:00:00Z',
      cursor: '100-1',
      events: [
        {
          id: '100-1',
          type: 'contract',
          contractId: CONTRACT_ID,
          ledger: 100,
          ledgerClosedAt: LEDGER_CLOSED_AT,
          transactionIndex: 1,
          operationIndex: 0,
          inSuccessfulContractCall: true,
          txHash: TX_HASH,
          topic: [nativeToScVal('transfer', { type: 'symbol' }).toXDR('base64')],
          value: nativeToScVal(7, { type: 'u32' }).toXDR('base64'),
        },
      ],
    } as Parameters<typeof rpc.parseRawEvents>[0]);

    const mockServer = { getEvents: jest.fn(() => Promise.resolve(parsed)) };
    const source = new RpcEventSource({
      startLedger: 1000,
      rpcUrl: 'http://localhost:8000',
      networkPassphrase: 'Test SDF Network ; September 2015',
      contractIds: [CONTRACT_ID],
    });
    (source as any).servers.set(source.activeRpcUrl, mockServer);

    const result = await source.getEvents(undefined);

    expect(result.events[0].txHash).toBe(TX_HASH);
    expect(result.events[0].ledgerClosedAt).toBe(LEDGER_CLOSED_AT);
  });

  it('RpcEventSource omits metadata fields when the source does not provide them', async () => {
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

    expect(result.events[0]).not.toHaveProperty('txHash');
    expect(result.events[0]).not.toHaveProperty('ledgerClosedAt');
  });

  it('HorizonEventSource maps transaction_hash and created_at', async () => {
    const fetchFn = jest.fn(() =>
      Promise.resolve({
        ok: true,
        status: 200,
        json: () =>
          Promise.resolve({
            _embedded: {
              records: [
                {
                  paging_token: 'tok-1',
                  type: 'set_trust_line_flags',
                  account: 'GACCOUNT',
                  ledger: 123,
                  created_at: LEDGER_CLOSED_AT,
                  transaction_hash: TX_HASH,
                },
              ],
            },
          }),
      }),
    ) as unknown as typeof fetch;

    const source = new HorizonEventSource({
      horizonUrl: 'https://horizon-testnet.stellar.org',
      accountId: 'GACCOUNT',
      fetchFn,
    });

    const result = await source.getEvents(undefined);

    expect(result.events[0].txHash).toBe(TX_HASH);
    expect(result.events[0].ledgerClosedAt).toBe(LEDGER_CLOSED_AT);
  });
});
