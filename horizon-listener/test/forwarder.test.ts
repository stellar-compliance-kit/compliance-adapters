/**
 * Copyright (c) 2026 stellar-compliance-kit
 * SPDX-License-Identifier: MIT
 */

import {
  KafkaForwarder,
  SqsForwarder,
  type EventForwarder,
  type KafkaProducer,
  type SqsClient,
} from '../src/forwarder';
import { MetricsRegistry, type AnyMetricsRegistry } from '../src/metrics';
import type { RawContractEvent } from '../src/eventSource';

const event: RawContractEvent = {
  id: '123-0',
  contractId: 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABH4M',
  ledger: 123,
  topic: ['transfer'],
  value: { amount: '10' },
};

describe('KafkaForwarder (#1005)', () => {
  it('publishes a decoded JSON envelope keyed by the event id', async () => {
    const send = jest.fn().mockResolvedValue(undefined);
    const producer: KafkaProducer = { send };
    const forwarder: EventForwarder = new KafkaForwarder({ topic: 'stellar.events', producer });

    await forwarder.send(event);

    expect(send).toHaveBeenCalledTimes(1);
    const record = send.mock.calls[0][0];
    expect(record.topic).toBe('stellar.events');
    expect(record.messages).toHaveLength(1);
    expect(record.messages[0].key).toBe(event.id);
    expect(JSON.parse(record.messages[0].value)).toEqual({ schemaVersion: 1, event });
    expect(record.messages[0].headers).toMatchObject({
      'Content-Type': 'application/json',
      'X-Compliance-Schema-Version': '1',
      'Idempotency-Key': event.id,
    });
  });

  it('supports custom keys and headers', async () => {
    const send = jest.fn().mockResolvedValue(undefined);
    const forwarder = new KafkaForwarder({
      topic: 'events',
      producer: { send },
      keyFromEvent: (e) => e.contractId,
      headers: () => ({ 'X-Tenant': 'acme' }),
    });
    await forwarder.send(event);
    expect(send.mock.calls[0][0].messages[0]).toMatchObject({
      key: event.contractId,
      headers: { 'X-Tenant': 'acme' },
    });
  });

  it('records metrics and rethrows producer failures', async () => {
    const inc = jest.fn();
    const observe = jest.fn();
    const metrics = {
      counter: { inc },
      histogram: { observe },
      gauge: { set: jest.fn() },
      expose: () => '',
      setLedgerLag: jest.fn(),
      getLedgerLag: () => 0,
    } as unknown as AnyMetricsRegistry;
    const forwarder = new KafkaForwarder({
      topic: 'events',
      producer: { send: jest.fn().mockRejectedValue(new Error('broker down')) },
      metrics,
    });
    await expect(forwarder.send(event)).rejects.toThrow('broker down');
    expect(inc).toHaveBeenCalledWith('forward', 'failure');
    expect(inc).not.toHaveBeenCalledWith('webhook', 'failure');
    expect(observe).toHaveBeenCalledWith('forward', expect.any(Number));

    const successful = new KafkaForwarder({
      topic: 'events',
      producer: { send: jest.fn().mockResolvedValue(undefined) },
      metrics,
    });
    await successful.send(event);
    expect(inc).toHaveBeenCalledWith('forward', 'success');
    expect(observe).toHaveBeenLastCalledWith('forward', expect.any(Number));
  });

  it('keeps Kafka counters and latency separate from webhook metrics', async () => {
    const metrics = new MetricsRegistry();
    const forwarder = new KafkaForwarder({
      topic: 'events',
      producer: { send: jest.fn().mockResolvedValue(undefined) },
      metrics,
    });

    await forwarder.send(event);

    expect(metrics.counter.get('forward', 'success')).toBe(1);
    expect(metrics.counter.get('webhook', 'success')).toBe(0);
    expect(metrics.histogram.snapshot('forward').count).toBe(1);
    expect(metrics.histogram.snapshot('webhook').count).toBe(0);
  });

  it('disconnects the producer on stop', async () => {
    const disconnect = jest.fn().mockResolvedValue(undefined);
    const forwarder = new KafkaForwarder({
      topic: 'events',
      producer: { send: jest.fn(), disconnect },
    });
    await forwarder.stop();
    expect(disconnect).toHaveBeenCalledTimes(1);
  });

  it('validates its options', () => {
    expect(() => new KafkaForwarder({ topic: '', producer: { send: jest.fn() } })).toThrow(/topic/);
    expect(() => new KafkaForwarder({ topic: 'events', producer: {} as KafkaProducer })).toThrow(
      /producer/,
    );
  });
});

describe('SqsForwarder (#1063)', () => {
  const queueUrl = 'https://sqs.us-east-1.amazonaws.com/123456789012/stellar-events';
  const okClient = () => ({ sendMessageBatch: jest.fn().mockResolvedValue({}) });

  it('implements the EventForwarder interface', () => {
    const forwarder: EventForwarder = new SqsForwarder({ queueUrl, client: okClient() });
    expect(typeof forwarder.send).toBe('function');
    expect(typeof forwarder.stop).toBe('function');
  });

  it('sends a single message with the decoded JSON envelope', async () => {
    const client = okClient();
    const forwarder = new SqsForwarder({ queueUrl, client });

    await forwarder.send(event);

    expect(client.sendMessageBatch).toHaveBeenCalledTimes(1);
    const params = client.sendMessageBatch.mock.calls[0][0];
    expect(params.QueueUrl).toBe(queueUrl);
    expect(params.Entries).toHaveLength(1);
    expect(JSON.parse(params.Entries[0].MessageBody)).toEqual({ schemaVersion: 1, event });
    expect(params.Entries[0].MessageAttributes).toMatchObject({
      'Content-Type': { DataType: 'String', StringValue: 'application/json' },
      'X-Compliance-Schema-Version': { StringValue: '1' },
      'Idempotency-Key': { DataType: 'String', StringValue: event.id },
    });
  });

  it('batches up to 10 messages per SendMessageBatch call', async () => {
    const client = okClient();
    const forwarder = new SqsForwarder({ queueUrl, client });

    const events: RawContractEvent[] = Array.from({ length: 11 }, (_, i) => ({
      ...event,
      id: `123-${i}`,
    }));
    await Promise.all(events.map((e) => forwarder.send(e)));

    expect(client.sendMessageBatch).toHaveBeenCalledTimes(2);
    expect(client.sendMessageBatch.mock.calls[0][0].Entries).toHaveLength(10);
    expect(client.sendMessageBatch.mock.calls[1][0].Entries).toHaveLength(1);
    expect(
      JSON.parse(client.sendMessageBatch.mock.calls[1][0].Entries[0].MessageBody).event.id,
    ).toBe('123-10');
  });

  it('flushes buffered messages on stop', async () => {
    const client = okClient();
    const forwarder = new SqsForwarder({ queueUrl, client, flushIntervalMs: 60_000 });

    const pending = forwarder.send(event);
    expect(client.sendMessageBatch).not.toHaveBeenCalled();

    await forwarder.stop();
    await pending;
    expect(client.sendMessageBatch).toHaveBeenCalledTimes(1);
    expect(client.sendMessageBatch.mock.calls[0][0].Entries).toHaveLength(1);
  });

  it('rejects only the entries SQS reports as failed', async () => {
    const client = {
      sendMessageBatch: jest
        .fn()
        .mockResolvedValue({ Failed: [{ Id: '1', Code: 'InternalError' }] }),
    };
    const forwarder = new SqsForwarder({ queueUrl, client });
    const [first, second] = await Promise.allSettled([
      forwarder.send(event),
      forwarder.send({ ...event, id: '123-1' }),
    ]);
    expect(first.status).toBe('fulfilled');
    expect(second.status).toBe('rejected');
  });

  it('records metrics on success and failure', async () => {
    const inc = jest.fn();
    const metrics = {
      counter: { inc },
      histogram: { observe: jest.fn() },
      gauge: { set: jest.fn() },
      expose: () => '',
      setLedgerLag: jest.fn(),
      getLedgerLag: () => 0,
    } as unknown as AnyMetricsRegistry;

    const ok = new SqsForwarder({ queueUrl, client: okClient(), metrics });
    await ok.send(event);
    expect(inc).toHaveBeenCalledWith('forward', 'success');

    inc.mockClear();
    const failing = new SqsForwarder({
      queueUrl,
      client: { sendMessageBatch: jest.fn().mockRejectedValue(new Error('sqs down')) },
      metrics,
    });
    await expect(failing.send(event)).rejects.toThrow('sqs down');
    expect(inc).toHaveBeenCalledWith('forward', 'failure');
  });

  it('records SQS metrics under the forward phase', async () => {
    const metrics = new MetricsRegistry();
    const forwarder = new SqsForwarder({ queueUrl, client: okClient(), metrics });

    await forwarder.send(event);
    await forwarder.stop();

    expect(metrics.counter.get('forward', 'success')).toBe(1);
    expect(metrics.counter.get('webhook', 'success')).toBe(0);
    expect(metrics.histogram.snapshot('forward').count).toBe(1);
    expect(metrics.histogram.snapshot('webhook').count).toBe(0);
  });

  it('validates its options', () => {
    expect(() => new SqsForwarder({ queueUrl: '', client: okClient() })).toThrow(/queueUrl/);
    expect(() => new SqsForwarder({ queueUrl, client: {} as SqsClient })).toThrow(/client/);
  });
});
