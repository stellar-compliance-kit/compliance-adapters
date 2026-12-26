import { CircuitOpenError } from '../src/circuitBreakerProvider';
import { defaultShouldRetry, withRetry } from '../src/retry';

const instantSleep = async (): Promise<void> => {};

describe('withRetry', () => {
  it('succeeds on the first try without retrying', async () => {
    const fn = jest.fn().mockResolvedValue('ok');

    const result = await withRetry(fn, { sleepFn: instantSleep });

    expect(result).toBe('ok');
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('succeeds after a couple of failures, within maxAttempts', async () => {
    const fn = jest
      .fn()
      .mockRejectedValueOnce(new Error('timeout'))
      .mockRejectedValueOnce(new Error('rate limited'))
      .mockResolvedValueOnce('ok');

    const result = await withRetry(fn, { maxAttempts: 5, sleepFn: instantSleep });

    expect(result).toBe('ok');
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it('rethrows the last error once maxAttempts is exhausted', async () => {
    const fn = jest
      .fn()
      .mockRejectedValueOnce(new Error('first'))
      .mockRejectedValueOnce(new Error('second'))
      .mockRejectedValueOnce(new Error('third'));

    await expect(withRetry(fn, { maxAttempts: 3, sleepFn: instantSleep })).rejects.toThrow(
      'third',
    );
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it('waits between attempts using exponential backoff', async () => {
    const fn = jest
      .fn()
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValueOnce('ok');
    const sleepFn = jest.fn().mockResolvedValue(undefined);

    await withRetry(fn, { maxAttempts: 3, baseMs: 100, jitter: false, sleepFn });

    expect(sleepFn).toHaveBeenCalledTimes(1);
    expect(sleepFn).toHaveBeenCalledWith(100);
  });

  it('does not retry a 401 from the watchlist API', async () => {
    const fn = jest.fn().mockRejectedValue(new Error('Watchlist API returned HTTP 401'));
    const sleepFn = jest.fn().mockResolvedValue(undefined);

    await expect(
      withRetry(fn, { maxAttempts: 5, baseMs: 100, jitter: false, sleepFn }),
    ).rejects.toThrow('401');
    expect(fn).toHaveBeenCalledTimes(1);
    expect(sleepFn).not.toHaveBeenCalled();
  });

  it('does not retry a validation error', async () => {
    const fn = jest.fn().mockRejectedValue(new Error('invalid address: not a strkey'));
    const sleepFn = jest.fn().mockResolvedValue(undefined);

    await expect(withRetry(fn, { maxAttempts: 5, sleepFn })).rejects.toThrow('invalid address');
    expect(fn).toHaveBeenCalledTimes(1);
    expect(sleepFn).not.toHaveBeenCalled();
  });

  it('does not retry an open circuit breaker', async () => {
    const fn = jest.fn().mockRejectedValue(new CircuitOpenError('chainalysis'));
    const sleepFn = jest.fn().mockResolvedValue(undefined);

    await expect(withRetry(fn, { maxAttempts: 5, sleepFn })).rejects.toThrow(CircuitOpenError);
    expect(fn).toHaveBeenCalledTimes(1);
    expect(sleepFn).not.toHaveBeenCalled();
  });

  it('still retries 429 responses and server errors', async () => {
    const fn = jest
      .fn()
      .mockRejectedValueOnce(Object.assign(new Error('HTTP 429'), { status: 429 }))
      .mockRejectedValueOnce(Object.assign(new Error('HTTP 503'), { status: 503 }))
      .mockResolvedValueOnce('ok');

    const result = await withRetry(fn, { maxAttempts: 5, sleepFn: instantSleep });

    expect(result).toBe('ok');
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it('honours a custom shouldRetry predicate', async () => {
    const fn = jest.fn().mockRejectedValue(new Error('nope'));
    const sleepFn = jest.fn().mockResolvedValue(undefined);

    await expect(
      withRetry(fn, {
        maxAttempts: 5,
        sleepFn,
        shouldRetry: (err) => (err as Error).message === 'yes-please',
      }),
    ).rejects.toThrow('nope');
    expect(fn).toHaveBeenCalledTimes(1);
    expect(sleepFn).not.toHaveBeenCalled();
  });

  it('exposes a default predicate covering status fields and messages', () => {
    expect(defaultShouldRetry(Object.assign(new Error('HTTP 400'), { status: 400 }))).toBe(false);
    expect(defaultShouldRetry(Object.assign(new Error('boom'), { statusCode: 404 }))).toBe(false);
    expect(defaultShouldRetry(Object.assign(new Error('axios'), { response: { status: 403 } }))).toBe(
      false,
    );
    expect(defaultShouldRetry(new Error('OpenSanctions request failed with status 500'))).toBe(
      true,
    );
    expect(defaultShouldRetry(new Error('request timed out'))).toBe(true);
    expect(defaultShouldRetry(new CircuitOpenError('eu'))).toBe(false);
  });
});
