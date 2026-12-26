/**
 * Copyright (c) 2026 stellar-compliance-kit
 * SPDX-License-Identifier: MIT
 */

import { PostgresDeadLetterQueue, type PostgresClient } from '../src/postgresDeadLetterQueue';
import { MetricsRegistry } from '../src/metrics';

function event(id: string) {
  return { id, contractId: 'C', ledger: 1, timestamp: 't', type: 'ev', data: {} } as never;
}

/** Small in-memory stand-in for a `pg` Client/Pool. */
class FakePgClient implements PostgresClient {
  rows: Record<string, unknown>[] = [];
  readonly statements: string[] = [];

  async query(text: string, values?: unknown[]): Promise<{ rows: unknown[]; rowCount?: number }> {
    this.statements.push(text);
    if (text.includes('CREATE TABLE') || text.includes('CREATE INDEX')) return { rows: [] };
    if (text.includes('INSERT INTO')) {
      const [id, rawEvent, rawError, timestamp] = values as string[];
      if (!this.rows.some((row) => row.event_id === id)) {
        this.rows.push({ event_id: id, event: rawEvent, error: rawError, timestamp });
      }
      return { rows: [] };
    }
    if (text.startsWith('SELECT COUNT')) return { rows: [{ count: this.rows.length }] };
    if (text.startsWith('SELECT event')) {
      return {
        rows: [...this.rows].sort((a, b) => String(a.event_id).localeCompare(String(b.event_id))),
      };
    }
    if (text.startsWith('DELETE') && values) {
      const before = this.rows.length;
      this.rows = this.rows.filter((row) => row.event_id !== values[0]);
      return { rows: [], rowCount: before - this.rows.length };
    }
    this.rows = [];
    return { rows: [], rowCount: 0 };
  }
}

describe('PostgresDeadLetterQueue (#1008)', () => {
  it('persists entries across instances and supports replay', async () => {
    const client = new FakePgClient();
    const first = new PostgresDeadLetterQueue({ client });
    await first.enqueue(event('a'), new Error('boom'));
    await first.enqueue(event('b'), new Error('boom'));

    const second = new PostgresDeadLetterQueue({ client });
    expect((await second.getAll()).map((e) => e.event.id)).toEqual(['a', 'b']);

    const delivered: string[] = [];
    const result = await second.replay(async (e) => {
      if ((e as { id: string }).id === 'b') throw new Error('down');
      delivered.push((e as { id: string }).id);
    });
    expect(result).toEqual({ delivered: 1, failed: 1, attempted: 2 });
    expect(delivered).toEqual(['a']);
    expect((await second.getAll()).map((e) => e.event.id)).toEqual(['b']);
    expect(await second.remove('missing')).toBe(false);
    await second.clear();
    expect(await second.getAll()).toEqual([]);
  });

  it('publishes queue size and validates table names', async () => {
    const metrics = new MetricsRegistry();
    const client = new FakePgClient();
    const queue = new PostgresDeadLetterQueue({ client, metrics, tableName: 'public.dlq' });
    await queue.enqueue(event('a'), new Error('x'));
    expect(metrics.getDlqSize()).toBe(1);
    expect(() => new PostgresDeadLetterQueue({ client, tableName: 'dlq; DROP TABLE x' })).toThrow(
      /Invalid Postgres DLQ table name/,
    );
  });
});

describe('PostgresDeadLetterQueue schema-qualified tables (#1259)', () => {
  it('generates a dot-free index name for a schema-qualified table', async () => {
    const client = new FakePgClient();
    const queue = new PostgresDeadLetterQueue({
      client,
      tableName: 'compliance.dead_letters',
    });
    await queue.enqueue(event('x'), new Error('boom'));

    const createIndex = client.statements.find((s) => s.startsWith('CREATE INDEX'));
    expect(createIndex).toBeDefined();
    // Index name must not contain a dot.
    const indexNameMatch = createIndex!.match(/CREATE INDEX IF NOT EXISTS (\S+) ON/);
    expect(indexNameMatch).not.toBeNull();
    const indexName = indexNameMatch![1];
    expect(indexName).not.toContain('.');
    expect(indexName).toBe('dead_letters_enqueued_at_idx');
  });

  it('quotes schema and table separately in DDL and DML', async () => {
    const client = new FakePgClient();
    const queue = new PostgresDeadLetterQueue({
      client,
      tableName: 'compliance.dead_letters',
    });
    await queue.enqueue(event('x'), new Error('boom'));

    const qualifiedRef = '"compliance"."dead_letters"';
    const ddlStatements = client.statements.filter(
      (s) => s.includes('CREATE TABLE') || s.includes('CREATE INDEX') || s.includes('INSERT INTO'),
    );
    for (const stmt of ddlStatements) {
      // Every statement that references the table must use the quoted form.
      if (
        stmt.includes('ON ') ||
        stmt.includes('INTO ') ||
        (stmt.includes('NOT EXISTS ') && stmt.includes('('))
      ) {
        expect(stmt).toContain(qualifiedRef);
      }
    }
  });

  it('uses unqualified quoted table name when no schema is given', async () => {
    const client = new FakePgClient();
    const queue = new PostgresDeadLetterQueue({
      client,
      tableName: 'dead_letters',
    });
    await queue.enqueue(event('x'), new Error('boom'));

    const createTable = client.statements.find((s) => s.includes('CREATE TABLE'));
    expect(createTable).toContain('"dead_letters"');
    expect(createTable).not.toContain('.');

    const createIndex = client.statements.find((s) => s.startsWith('CREATE INDEX'));
    expect(createIndex).toContain('dead_letters_enqueued_at_idx');
    expect(createIndex).not.toMatch(/dead_letters_enqueued_at_idx.*\./);
  });

  it('default table name produces valid quoted SQL', async () => {
    const client = new FakePgClient();
    const queue = new PostgresDeadLetterQueue({ client });
    await queue.enqueue(event('x'), new Error('boom'));

    const createTable = client.statements.find((s) => s.includes('CREATE TABLE'));
    expect(createTable).toContain('"dead_letter_queue"');

    const createIndex = client.statements.find((s) => s.startsWith('CREATE INDEX'));
    expect(createIndex).toContain('dead_letter_queue_enqueued_at_idx');
    expect(createIndex).toContain('ON "dead_letter_queue"');
  });

  it('rejects a table name with an embedded dot that fails identifier validation', () => {
    const client = new FakePgClient();
    // Two dots → not a valid schema.table pattern
    expect(() => new PostgresDeadLetterQueue({ client, tableName: 'a.b.c' })).toThrow(
      /Invalid Postgres DLQ table name/,
    );
  });

  it('DML statements use the quoted schema-qualified reference', async () => {
    const client = new FakePgClient();
    const queue = new PostgresDeadLetterQueue({
      client,
      tableName: 'events.dlq',
    });
    await queue.enqueue(event('e1'), new Error('boom'));
    await queue.getAll();
    await queue.remove('e1');
    await queue.clear();

    const qualifiedRef = '"events"."dlq"';
    const dmlStatements = client.statements.filter(
      (s) => s.includes('INSERT') || s.includes('SELECT') || s.includes('DELETE'),
    );
    expect(dmlStatements.length).toBeGreaterThan(0);
    for (const stmt of dmlStatements) {
      expect(stmt).toContain(qualifiedRef);
    }
  });
});

describe('PostgresDeadLetterQueue initialisation retry (#1260)', () => {
  /**
   * A client that rejects the first N DDL queries, then succeeds.
   * DML queries (INSERT, SELECT, DELETE) always succeed so we can verify
   * that subsequent operations work after a retry.
   */
  class FlakeyPgClient implements PostgresClient {
    rows: Record<string, unknown>[] = [];
    readonly statements: string[] = [];
    private ddlFailuresRemaining: number;

    constructor(ddlFailures = 1) {
      this.ddlFailuresRemaining = ddlFailures;
    }

    async query(text: string, values?: unknown[]): Promise<{ rows: unknown[]; rowCount?: number }> {
      this.statements.push(text);
      const isDdl = text.includes('CREATE TABLE') || text.includes('CREATE INDEX');
      if (isDdl && this.ddlFailuresRemaining > 0) {
        this.ddlFailuresRemaining--;
        throw new Error('connection refused');
      }
      if (isDdl) return { rows: [] };
      if (text.includes('INSERT INTO')) {
        const [id, rawEvent, rawError, timestamp] = values as string[];
        if (!this.rows.some((r) => r.event_id === id)) {
          this.rows.push({ event_id: id, event: rawEvent, error: rawError, timestamp });
        }
        return { rows: [] };
      }
      if (text.startsWith('SELECT COUNT')) return { rows: [{ count: this.rows.length }] };
      if (text.startsWith('SELECT event')) {
        return {
          rows: [...this.rows].sort((a, b) => String(a.event_id).localeCompare(String(b.event_id))),
        };
      }
      if (text.startsWith('DELETE') && values) {
        const before = this.rows.length;
        this.rows = this.rows.filter((r) => r.event_id !== values[0]);
        return { rows: [], rowCount: before - this.rows.length };
      }
      this.rows = [];
      return { rows: [], rowCount: 0 };
    }
  }

  it('retries initialize after a transient failure and enqueues successfully', async () => {
    const client = new FlakeyPgClient(1); // first DDL call fails once
    const queue = new PostgresDeadLetterQueue({ client });

    // First attempt: initialize fails.
    await expect(queue.enqueue(event('x'), new Error('boom'))).rejects.toThrow(
      'connection refused',
    );

    // Second attempt: DB is back — should initialise and enqueue without error.
    await expect(queue.enqueue(event('x'), new Error('boom'))).resolves.not.toThrow();
    expect((await queue.getAll()).map((e) => e.event.id)).toEqual(['x']);
  });

  it('does not cache a rejected initialisation promise', async () => {
    const client = new FlakeyPgClient(1);
    const queue = new PostgresDeadLetterQueue({ client });

    await expect(queue.initialize()).rejects.toThrow('connection refused');
    // After the rejection the cached promise must be cleared.
    // A second call must issue new DDL queries rather than replaying the error.
    await expect(queue.initialize()).resolves.not.toThrow();

    const ddlStatements = client.statements.filter(
      (s) => s.includes('CREATE TABLE') || s.includes('CREATE INDEX'),
    );
    // Two CREATE TABLE attempts (one failed, one succeeded) plus one CREATE INDEX.
    expect(ddlStatements.filter((s) => s.includes('CREATE TABLE'))).toHaveLength(2);
  });

  it('a successful initialize is not retried on subsequent calls', async () => {
    const client = new FlakeyPgClient(0); // succeeds immediately
    const queue = new PostgresDeadLetterQueue({ client });

    await queue.initialize();
    await queue.initialize();
    await queue.initialize();

    // DDL must run exactly once despite three calls.
    const ddlCount = client.statements.filter(
      (s) => s.includes('CREATE TABLE') || s.includes('CREATE INDEX'),
    ).length;
    expect(ddlCount).toBe(2); // one CREATE TABLE + one CREATE INDEX
  });

  it('concurrent callers during a transient failure all receive the error and all succeed on retry', async () => {
    const client = new FlakeyPgClient(1);
    const queue = new PostgresDeadLetterQueue({ client });

    // Fire three concurrent initialise calls while the DB is down.
    const results = await Promise.allSettled([
      queue.initialize(),
      queue.initialize(),
      queue.initialize(),
    ]);
    // All three must reject — none should silently swallow the error.
    for (const r of results) {
      expect(r.status).toBe('rejected');
    }

    // After the failure the cache is cleared; a fresh call must succeed.
    await expect(queue.initialize()).resolves.not.toThrow();
  });
});
