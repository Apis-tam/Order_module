import { describe, expect, it } from 'vitest';
import { startPolling } from '../src/polling';

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

describe('startPolling', () => {
  it('runs at once, again immediately while there is more work, then waits for the interval', async () => {
    let calls = 0;
    const loop = startPolling(
      () => {
        calls += 1;
        return Promise.resolve(calls < 3); // "more work" twice
      },
      60_000,
      () => undefined,
    );
    await tick();
    await loop.stop();
    expect(calls).toBe(3);
  });

  it('keeps running after a failed tick and reports the error', async () => {
    const errors: unknown[] = [];
    let calls = 0;
    const loop = startPolling(
      () => {
        calls += 1;
        return calls === 1 ? Promise.reject(new Error('boom')) : Promise.resolve(false);
      },
      1,
      (error) => errors.push(error),
    );
    await new Promise((resolve) => setTimeout(resolve, 30));
    await loop.stop();
    expect(errors).toHaveLength(1);
    expect(calls).toBeGreaterThan(1);
  });

  it('stop() waits for the running tick and no tick starts afterwards', async () => {
    let finished = 0;
    let calls = 0;
    const loop = startPolling(
      async () => {
        calls += 1;
        await new Promise((resolve) => setTimeout(resolve, 20));
        finished += 1;
        return true;
      },
      1,
      () => undefined,
    );
    await tick();
    await loop.stop();
    const callsAtStop = calls;
    expect(finished).toBe(calls);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(calls).toBe(callsAtStop);
  });
});
