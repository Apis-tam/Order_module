import { describe, expect, it } from 'vitest';
import { statusesOf, useWorkerTestEnv, waitFor } from './helpers';

const t = useWorkerTestEnv();

// Nothing listens on port 1: every connection attempt is refused.
const UNREACHABLE_REDIS = { url: 'redis://127.0.0.1:1', prefix: 'unreachable' };

describe('worker without Redis', () => {
  it('AC-9-3 the sweeper expires overdue orders while Redis is unreachable', async () => {
    await t.seed();
    const order = await t.createOrder();
    t.clock.set(order.expiresAt);

    const settings = { ...t.workerDeps().settings, redis: UNREACHABLE_REDIS };
    const worker = t.startWorker({ settings });

    await waitFor('order expired', async () =>
      (await statusesOf(t.pool, order.id)).payment === 'expired' ? true : undefined,
    );
    const started = Date.now();
    await worker.stop();
    expect(Date.now() - started).toBeLessThan(settings.closeTimeoutMs + 1000);
  });
});
