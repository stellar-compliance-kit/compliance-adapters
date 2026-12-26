import { nativeToScVal, rpc, xdr } from '@stellar/stellar-sdk';
import { RpcEventSource } from '../src/eventSource';
import { MetricsRegistry } from '../src/metrics';

describe('RpcEventSource per-event decode failure (issue #1244)', () => {
  const CONTRACT_ID = 'CA3D5KRYM6CB7OWQ6TWYRR3Z4T7GNZLKERYNZGGA5SOAOPIFY6YQGAXE';

  function rawEvent(id: string, topicBase64: string, valueBase64: string) {
    return {
      id,
      type: 'contract',
      contractId: CONTRACT_ID,
      ledger: 100,
      ledgerClosedAt: '2026-12-16T00:00:00Z',
      transactionIndex: 1,
      operationIndex: 0,
      inSuccessfulContractCall: true,
      txHash: 'a'.repeat(64),
      topic: [topicBase64],
      value: valueBase64,
    };
  }

  it('falls back to base64 XDR for the bad event while still decoding the good event', async () => {
    const goodTopic = nativeToScVal('transfer', { type: 'symbol' });
    const goodValue = nativeToScVal(42, { type: 'u32' });
    const badTopic = nativeToScVal('broken', { type: 'symbol' });
    const badValue = nativeToScVal(99, { type: 'u32' });
    const badValueBase64 = badValue.toXDR('base64');

    const parsed = rpc.parseRawEvents({
      latestLedger: 1000,
      oldestLedger: 1,
      latestLedgerCloseTime: '2026-12-16T00:00:00Z',
      oldestLedgerCloseTime: '2026-12-15T00:00:00Z',
      cursor: '100-2',
      events: [
        rawEvent('100-1', goodTopic.toXDR('base64'), goodValue.toXDR('base64')),
        rawEvent('100-2', badTopic.toXDR('base64'), badValueBase64),
      ],
    } as Parameters<typeof rpc.parseRawEvents>[0]);

    // Simulate a value that fails scValToNative (unsupported/broken ScVal) while
    // still being able to produce its base64 XDR fallback.
    const badParsedValue = parsed.events[1].value as xdr.ScVal;
    badParsedValue.switch = () => {
      throw new Error('unsupported ScVal variant');
    };
    (badParsedValue as any).toXDR = () => badValueBase64;

    const mockServer = { getEvents: jest.fn(() => Promise.resolve(parsed)) };
    const logger = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
    const metrics = new MetricsRegistry();
    const source = new RpcEventSource({
      startLedger: 1000,
      rpcUrl: 'http://localhost:8000',
      networkPassphrase: 'Test SDF Network ; September 2015',
      contractIds: [CONTRACT_ID],
      decode: 'native',
      logger,
      metrics,
    });
    (source as any).servers.set(source.activeRpcUrl, mockServer);

    const result = await source.getEvents(undefined);

    // The page succeeds and the cursor advances past both events.
    expect(result.events).toHaveLength(2);
    expect(result.nextCursor).toBe('100-2');

    // Good event is decoded natively.
    expect(result.events[0].value).toBe(42);
    expect(result.events[0].topic).toEqual(['transfer']);
    expect(result.events[0].decodeError).toBeUndefined();

    // Bad event falls back to base64 XDR with a marker.
    expect(result.events[1].topic).toEqual([badTopic.toXDR('base64')]);
    expect(result.events[1].value).toBe(badValueBase64);
    expect(result.events[1].decodeError).toContain('unsupported ScVal variant');

    // Warning logged and failure counted.
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn.mock.calls[0][0]).toContain('100-2');
    expect(metrics.counter.get('event_decode', 'failure')).toBe(1);
    expect(metrics.expose()).toContain('phase="event_decode",outcome="failure"} 1');
  });

  it('falls back to base64 XDR when a topic segment fails to decode', async () => {
    const topic = xdr.ScVal.scvSymbol('bad-topic');
    const topicBase64 = topic.toXDR('base64');
    const value = nativeToScVal(7, { type: 'u32' });
    const valueBase64 = value.toXDR('base64');

    const badTopic = xdr.ScVal.scvSymbol('bad-topic');
    // Make scValToNative throw while keeping toXDR usable for the fallback.
    badTopic.switch = () => {
      throw new Error('topic decode failed');
    };
    (badTopic as any).toXDR = () => topicBase64;

    const mockServer = {
      getEvents: jest.fn(() =>
        Promise.resolve({
          events: [
            {
              id: '100-1',
              contractId: CONTRACT_ID,
              ledger: 100,
              topic: [badTopic],
              value: xdr.ScVal.fromXDR(valueBase64, 'base64'),
            },
          ],
          cursor: '100-1',
        }),
      ),
    };
    const logger = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
    const source = new RpcEventSource({
      startLedger: 1000,
      rpcUrl: 'http://localhost:8000',
      networkPassphrase: 'Test SDF Network ; September 2015',
      contractIds: [CONTRACT_ID],
      decode: 'native',
      logger,
    });
    (source as any).servers.set(source.activeRpcUrl, mockServer);

    const result = await source.getEvents(undefined);

    expect(result.events[0].topic).toEqual([topicBase64]);
    expect(result.events[0].value).toBe(valueBase64);
    expect(result.events[0].decodeError).toContain('topic decode failed');
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });
});
