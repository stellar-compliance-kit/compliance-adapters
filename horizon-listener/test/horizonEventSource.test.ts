/**
 * Tests for HorizonEventSource (issue #1261):
 *   - defaults to successful-only operations (include_failed=false)
 *   - includeFailed option passes include_failed=true
 *   - successful field is set on events when includeFailed is on
 */

import { HorizonEventSource } from '../src/horizonEventSource';

function makeRecord(overrides: Record<string, unknown> = {}) {
  return {
    paging_token: 'token-1',
    type: 'payment',
    ledger: 100,
    transaction_successful: true,
    ...overrides,
  };
}

function makeHorizonResponse(records: unknown[]) {
  return {
    ok: true,
    json: async () => ({ _embedded: { records } }),
  } as unknown as Response;
}

describe('HorizonEventSource (issue #1261)', () => {
  it('sends include_failed=false by default', async () => {
    const fetchFn = jest.fn().mockResolvedValue(makeHorizonResponse([]));
    const source = new HorizonEventSource({
      horizonUrl: 'https://horizon.example.org',
      fetchFn,
    });

    await source.getEvents(undefined);

    const url = new URL(fetchFn.mock.calls[0][0] as string);
    expect(url.searchParams.get('include_failed')).toBe('false');
  });

  it('sends include_failed=true when includeFailed option is set', async () => {
    const fetchFn = jest.fn().mockResolvedValue(makeHorizonResponse([]));
    const source = new HorizonEventSource({
      horizonUrl: 'https://horizon.example.org',
      includeFailed: true,
      fetchFn,
    });

    await source.getEvents(undefined);

    const url = new URL(fetchFn.mock.calls[0][0] as string);
    expect(url.searchParams.get('include_failed')).toBe('true');
  });

  it('does not set successful field on events when includeFailed is off (default)', async () => {
    const fetchFn = jest
      .fn()
      .mockResolvedValue(makeHorizonResponse([makeRecord({ transaction_successful: true })]));
    const source = new HorizonEventSource({
      horizonUrl: 'https://horizon.example.org',
      fetchFn,
    });

    const { events } = await source.getEvents(undefined);

    expect(events).toHaveLength(1);
    expect('successful' in events[0]).toBe(false);
  });

  it('sets successful=true on events whose transaction succeeded when includeFailed is on', async () => {
    const fetchFn = jest
      .fn()
      .mockResolvedValue(makeHorizonResponse([makeRecord({ transaction_successful: true })]));
    const source = new HorizonEventSource({
      horizonUrl: 'https://horizon.example.org',
      includeFailed: true,
      fetchFn,
    });

    const { events } = await source.getEvents(undefined);

    expect(events).toHaveLength(1);
    expect((events[0] as { successful?: boolean }).successful).toBe(true);
  });

  it('sets successful=false on events whose transaction failed when includeFailed is on', async () => {
    const fetchFn = jest
      .fn()
      .mockResolvedValue(makeHorizonResponse([makeRecord({ transaction_successful: false })]));
    const source = new HorizonEventSource({
      horizonUrl: 'https://horizon.example.org',
      includeFailed: true,
      fetchFn,
    });

    const { events } = await source.getEvents(undefined);

    expect(events).toHaveLength(1);
    expect((events[0] as { successful?: boolean }).successful).toBe(false);
  });

  it('defaults successful=true when transaction_successful is absent and includeFailed is on', async () => {
    const record = { paging_token: 'token-1', type: 'payment', ledger: 100 };
    const fetchFn = jest.fn().mockResolvedValue(makeHorizonResponse([record]));
    const source = new HorizonEventSource({
      horizonUrl: 'https://horizon.example.org',
      includeFailed: true,
      fetchFn,
    });

    const { events } = await source.getEvents(undefined);

    expect((events[0] as { successful?: boolean }).successful).toBe(true);
  });
});
