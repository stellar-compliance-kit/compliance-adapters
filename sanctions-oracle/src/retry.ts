/**
 * Copyright (c) 2026 stellar-compliance-kit
 * SPDX-License-Identifier: MIT
 */

import { retryWithBackoff } from '@compliance-adapters/backoff';
import { CircuitOpenError } from './circuitBreakerProvider';

export interface RetryOptions {
  /** Total attempts before giving up, including the first. Defaults to 3. */
  maxAttempts?: number;
  baseMs?: number;
  maxMs?: number;
  jitter?: boolean;
  randomFn?: () => number;
  /** Injectable so tests don't have to wait out real backoff delays. */
  sleepFn?: (ms: number) => Promise<void>;
  /**
   * Decides whether a failed attempt should be retried. Defaults to
   * {@link defaultShouldRetry}, which fails fast on permanent errors
   * (client 4xx other than 408/429, open circuits, validation errors).
   */
  shouldRetry?: (err: unknown) => boolean;
  /** Optional AbortSignal cancelling pending retries. */
  signal?: AbortSignal;
  /** Optional monotonic clock used to measure the `maxElapsedMs` budget. */
  now?: () => number;
  /** Optional total elapsed-time budget in milliseconds. */
  maxElapsedMs?: number;
  /** Invoked before each retry sleep with attempt, error and delay. */
  onRetry?: (info: { attempt: number; error: unknown; delayMs: number }) => void;
}

const statusPropertyCandidates = ['status', 'statusCode'] as const;

/**
 * Best-effort extraction of an HTTP status code from an error thrown by a
 * provider: direct `status`/`statusCode` fields, nested axios-style
 * `response.status`, or the `HTTP <code>` / `status <code>` patterns used in
 * messages thrown by the bundled REST providers.
 */
export function httpStatusFromError(err: unknown): number | undefined {
  if (err === null || typeof err !== 'object') {
    if (typeof err === 'string') {
      return statusFromMessage(err);
    }
    return undefined;
  }
  const record = err as {
    status?: unknown;
    statusCode?: unknown;
    response?: { status?: unknown; statusCode?: unknown };
  };
  for (const candidate of statusPropertyCandidates) {
    const value = record[candidate];
    if (typeof value === 'number' && Number.isInteger(value)) return value;
  }
  const responseStatus = record.response?.status ?? record.response?.statusCode;
  if (typeof responseStatus === 'number' && Number.isInteger(responseStatus)) {
    return responseStatus;
  }
  const message = (err as { message?: unknown }).message;
  if (typeof message === 'string') {
    return statusFromMessage(message);
  }
  return undefined;
}

function statusFromMessage(message: string): number | undefined {
  const match = /(?:\bHTTP\b|\bstatus\b|\bstatus code\b)[^\d]*(\d{3})/i.exec(message);
  if (!match) return undefined;
  const status = Number(match[1]);
  return status >= 100 && status <= 599 ? status : undefined;
}

/**
 * Default retry predicate: retry transient failures, fail fast on permanent
 * ones. Client errors (4xx) other than 408 Request Timeout and 429 Too Many
 * Requests cannot succeed on retry, and an open circuit breaker already
 * decided the upstream is down, so neither is retried. Validation-style
 * errors (address/input rejected locally) are equally permanent.
 */
export function defaultShouldRetry(err: unknown): boolean {
  if (err instanceof CircuitOpenError) return false;
  const name = (err as { name?: unknown })?.name;
  if (typeof name === 'string' && /valid/i.test(name)) return false;
  const message = (err as { message?: unknown })?.message;
  if (typeof message === 'string' && /invalid address/i.test(message)) return false;
  const status = httpStatusFromError(err);
  if (status === undefined) return true;
  if (status === 408 || status === 429) return true;
  if (status >= 400 && status < 500) return false;
  return true;
}

/**
 * Runs `fn`, retrying on rejection up to `maxAttempts` total attempts with
 * exponential backoff between tries. Permanent errors — client 4xx responses
 * other than 408/429, open circuit breakers and validation failures — are
 * re-thrown immediately instead of burning attempts that cannot succeed.
 * Rethrows the last error if every attempt fails.
 *
 * @example
 * ```ts
 * const data = await withRetry(() => fetchSanctionsList(), {
 *   maxAttempts: 5,
 *   baseMs: 250,
 *   jitter: true,
 * });
 * ```
 *
 * @example
 * ```ts
 * // Deterministic backoff in tests
 * await withRetry(() => flakyCall(), {
 *   maxAttempts: 2,
 *   sleepFn: async () => {},
 * });
 * ```
 */
export function withRetry<T>(fn: () => Promise<T>, options: RetryOptions = {}): Promise<T> {
  const { shouldRetry = defaultShouldRetry, ...rest } = options;
  return retryWithBackoff(fn, { ...rest, shouldRetry });
}
