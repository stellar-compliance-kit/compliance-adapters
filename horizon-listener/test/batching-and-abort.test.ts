/**
 * Copyright (c) 2026 stellar-compliance-kit
 * SPDX-License-Identifier: MIT
 */

import { HorizonListener } from '../src/listener';
import { HttpWebhookSender } from '../src/webhook';
import type { EventSource, RawContractEvent } from '../src/eventSource';

function makeEvent(id: string): RawContractEvent {
  return {
    id,
    contractId: 'CDENYLISTGATE',
    ledger: 100,
    topic: ['denylist_added'],
    value: { id },
  };
}

function makeLogger() {
  return { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
}

describe('horizon-listener batching, flush, backoff, and abortable retries', () => {
  it('delivers a whole page in one batch at default concurrency via onBatch (#1229)', async () => {
    const events = [makeEvent('e1'), makeEvent('e2'), makeEvent('e3'), makeEvent('e4')];
    const fetchImpl = jest.fn().mockResolvedValue(new Response(null, { status: 200 }));
    const sender = new HttpWebhookSender({
      url: 'https://example.com/hook',
      fetchImpl: fetchImpl as unknown as typeof fetch,
      batchSize: 10,
      batchMaxWaitMs: 200,
    });

    const eventSource: EventSource = {
      getEvents: jest.fn().mockResolvedValueOnce({ events, nextCursor: 'cursor-1' }),
    };

    const listener = new HorizonListener({
      eventSource,
      logger: makeLogger(),
      onEvent: (event, ctx, signal) => sender.send(event, ctx, signal),
      onBatch: (batch, ctx, signal) => sender.sendBatch(batch, ctx, signal),
      sleep: async () => {
        listener.stop();
      },
    });

    await listener.start();

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const body = JSON.parse(fetchImpl.mock.calls[0][1].body as string);
    expect(body.events.map((e: RawContractEvent) => e.id)).toEqual(['e1', 'e2', 'e3', 'e4']);
  });

  it('waits for in-flight timer-triggered batches in HttpWebhookSender.flush() (#1230)', async () => {
    let resolveFetch!: (res: Response) => void;
    let markStarted!: () => void;
    const started = new Promise<void>((r) => (markStarted = r));
    const fetchImpl = jest.fn().mockImplementation(
      () =>
        new Promise<Response>((res) => {
          resolveFetch = res;
          markStarted();
        }),
    );

    const sender = new HttpWebhookSender({
      url: 'https://example.com/hook',
      fetchImpl: fetchImpl as unknown as typeof fetch,
      batchSize: 10,
      batchMaxWaitMs: 10,
    });

    const sendPromise = sender.send(makeEvent('e-inflight'));
    await started;

    let flushResolved = false;
    const flushPromise = sender.flush().then(() => {
      flushResolved = true;
    });

    await Promise.resolve();
    expect(flushResolved).toBe(false);

    resolveFetch(new Response(null, { status: 200 }));
    await Promise.all([sendPromise, flushPromise]);
    expect(flushResolved).toBe(true);
  });

  it('starts eventRetry backoff at the first step (attempt 0) (#1231)', async () => {
    const delays: number[] = [];
    const eventSource: EventSource = {
      getEvents: jest.fn().mockResolvedValueOnce({
        events: [makeEvent('e-backoff')],
        nextCursor: 'cursor-1',
      }),
    };

    const listener = new HorizonListener({
      eventSource,
      logger: makeLogger(),
      eventRetry: { maxRetries: 3, baseMs: 100, jitter: false },
      onEvent: jest.fn().mockRejectedValue(new Error('fail')),
      onEventFailure: jest.fn(),
      sleep: async (ms) => {
        delays.push(ms);
        if (delays.length >= 2) {
          listener.stop();
        }
      },
    });

    await listener.start();

    expect(delays[0]).toBe(100);
    expect(delays[1]).toBe(200);
  });

  it('interrupts event retry backoff promptly when stop() is called (#1232)', async () => {
    const eventSource: EventSource = {
      getEvents: jest.fn().mockResolvedValueOnce({
        events: [makeEvent('e-abort')],
        nextCursor: 'cursor-1',
      }),
    };

    let onEventCalls = 0;
    const listener = new HorizonListener({
      eventSource,
      logger: makeLogger(),
      eventRetry: { maxRetries: 5, baseMs: 60_000, jitter: false },
      onEvent: async () => {
        onEventCalls += 1;
        setTimeout(() => listener.stop(), 10);
        throw new Error('transient');
      },
    });

    const start = Date.now();
    await listener.start();
    const elapsed = Date.now() - start;

    expect(onEventCalls).toBe(1);
    expect(elapsed).toBeLessThan(2_000);
  });
});
