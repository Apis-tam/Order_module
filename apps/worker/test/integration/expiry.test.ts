import { productFixture } from '@fena/db/test-support';
import { describe, expect, it } from 'vitest';
import { sweepExpiredOrders } from '../../src/expiry';
import { relayOutboxBatch } from '../../src/outbox-relay';
import {
  countersOf,
  countRows,
  couponStateOf,
  FakeMailer,
  statusesOf,
  stockOf,
  TEST_RETRY_POLICY,
  useWorkerTestEnv,
  waitFor,
} from './helpers';

const t = useWorkerTestEnv();

const relay = (enqueue = t.producer().enqueue) =>
  relayOutboxBatch({ ...t.workerDeps(), enqueue, retryPolicy: TEST_RETRY_POLICY });

const isExpired = (orderId: string) => async () =>
  (await statusesOf(t.pool, orderId)).payment === 'expired';

const expiryJob = (data: { orderId: string; expiresAt: string }, jobId: string) => ({
  queue: 'order-expiry' as const,
  name: 'expire-order' as const,
  data,
  opts: { jobId, delay: 0, attempts: 1, backoff: { type: 'exponential' as const, delay: 10 } },
});

describe('expiry: delayed job', () => {
  it('AC-8-3 AC-9-1 the delayed job expires the order at expiresAt, with no client activity', async () => {
    await t.seed();
    const order = await t.createOrder({
      items: [{ productId: 'p', quantity: 3 }],
      couponCode: 'ALL10',
    });
    const expiresAt = Date.parse(order.expiresAt);
    // Published 200 ms before the deadline, so the job is delayed by 200 ms.
    t.clock.set(new Date(expiresAt - 200));
    await relay();
    const [job] = await t.queue('order-expiry').getJobs(['delayed']);
    expect(job?.opts.delay).toBe(200);
    t.clock.set(new Date(expiresAt));
    const mailer = new FakeMailer();

    t.startProcessors({ mailer }); // no sweeper: only the delayed job can expire the order
    await waitFor('order expired', isExpired(order.id));

    expect(await statusesOf(t.pool, order.id)).toEqual({ payment: 'expired', order: 'cancelled' });
    expect((await t.queue('order-expiry').getJob(job?.id ?? ''))?.returnvalue).toEqual({
      expired: true,
    });
    expect(await stockOf(t.pool, 'p')).toBe(10);
    expect(await couponStateOf(t.pool, 'c', 'ALL10')).toBe('available');
    expect((await countersOf(t.pool, 'c')).abandoned).toBe(1);
    // AC-10-3: no confirmation email for an expired order.
    expect(await countRows(t.pool, 'notifications')).toBe(0);
    expect(mailer.delivered).toHaveLength(0);
  });

  it('AC-8-7 NFR-12 the expiry job delivered twice changes stock and counters once', async () => {
    await t.seed();
    const order = await t.createOrder({ items: [{ productId: 'p', quantity: 3 }] });
    t.clock.set(order.expiresAt);
    const data = { orderId: order.id, expiresAt: order.expiresAt };
    const producer = t.producer();
    await producer.enqueue(expiryJob(data, 'first-delivery'));
    await producer.enqueue(expiryJob(data, 'second-delivery'));

    t.startProcessors();
    const queue = t.queue('order-expiry');
    await waitFor('both jobs done', async () => (await queue.getCompletedCount()) === 2);

    const results = await Promise.all(
      ['first-delivery', 'second-delivery'].map(
        async (id): Promise<unknown> => (await queue.getJob(id))?.returnvalue,
      ),
    );
    expect(results).toContainEqual({ expired: true });
    expect(results).toContainEqual({ expired: false });
    expect((await countersOf(t.pool, 'c')).abandoned).toBe(1);
    expect(await stockOf(t.pool, 'p')).toBe(10);
  });

  it('AC-8-11 the expiry job of an order paid in time changes nothing', async () => {
    const order = await t.paidOrder();
    t.clock.set(order.expiresAt);
    await t
      .producer()
      .enqueue(expiryJob({ orderId: order.id, expiresAt: order.expiresAt }, 'late'));

    t.startProcessors();
    const queue = t.queue('order-expiry');
    await waitFor('job done', async () => (await queue.getCompletedCount()) === 1);

    expect((await queue.getJob('late'))?.returnvalue).toEqual({ expired: false });
    expect(await statusesOf(t.pool, order.id)).toEqual({ payment: 'paid', order: 'confirmed' });
    expect(await countersOf(t.pool, 'c')).toEqual({ completed: 1, abandoned: 0 });
    expect(await stockOf(t.pool, 'p')).toBe(9);
  });
});

describe('expiry: sweeper (safety net)', () => {
  it('AC-9-3 Redis lost the delayed job: the sweeper still expires the order', async () => {
    await t.seed();
    const order = await t.createOrder();
    await relay();
    // Simulate a Redis flush: every key of this test's queues is gone.
    await t.queue('order-expiry').obliterate({ force: true });
    expect(await t.queue('order-expiry').getJobCountByTypes('delayed', 'wait')).toBe(0);
    t.clock.set(order.expiresAt);

    t.startWorker();
    await waitFor('order expired', isExpired(order.id));

    expect(await stockOf(t.pool, 'p')).toBe(10);
    expect((await countersOf(t.pool, 'c')).abandoned).toBe(1);
  });

  it('AC-9-2 orders that became overdue while the worker was down expire on the first sweep', async () => {
    await t.seed();
    const orders = [await t.createOrder(), await t.createOrder(), await t.createOrder()];
    t.clock.advanceSeconds(3600); // the worker was down when expiresAt passed

    // A sweep interval of 60 s: only the sweep at start-up can be the one that expires them.
    const deps = t.workerDeps();
    t.startWorker({ settings: { ...deps.settings, expirySweepIntervalMs: 60_000 } });
    for (const order of orders) await waitFor(`order ${order.id} expired`, isExpired(order.id));

    expect((await countersOf(t.pool, 'c')).abandoned).toBe(3);
    expect(await stockOf(t.pool, 'p')).toBe(10);
  });

  it('AC-9-2 the sweep handles more overdue orders than one batch', async () => {
    await t.seed({ products: [productFixture({ id: 'bulk', inStock: 1000 })] });
    const count = 101; // batch size 100
    for (let i = 0; i < count; i += 1) {
      await t.createOrder({ items: [{ productId: 'bulk', quantity: 1 }] });
    }
    t.clock.advanceSeconds(3600);

    const expired = await sweepExpiredOrders(t.pool, t.clock.read);

    expect(expired).toHaveLength(count);
    expect(await countRows(t.pool, 'orders', `payment_status = 'pending'`)).toBe(0);
    expect((await countersOf(t.pool, 'c')).abandoned).toBe(count);
  });

  it('R2 the sweeper leaves an order alone until expiresAt', async () => {
    await t.seed();
    const order = await t.createOrder();
    t.clock.set(new Date(Date.parse(order.expiresAt) - 1));

    expect(await sweepExpiredOrders(t.pool, t.clock.read)).toEqual([]);
    t.clock.set(order.expiresAt);
    expect(await sweepExpiredOrders(t.pool, t.clock.read)).toEqual([order.id]);
    // AC-8-7: a second sweep (or a second worker instance) changes nothing.
    expect(await sweepExpiredOrders(t.pool, t.clock.read)).toEqual([]);
    expect((await countersOf(t.pool, 'c')).abandoned).toBe(1);
  });
});
