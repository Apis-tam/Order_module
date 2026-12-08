import { describe, expect, it } from 'vitest';
import type { JobSpec } from '../../src/jobs';
import { relayOutboxBatch, type Enqueue } from '../../src/outbox-relay';
import {
  countRows,
  FakeMailer,
  LOG_LEVEL_ERROR,
  notificationOf,
  TEST_RETRY_POLICY,
  unpublishedEvents,
  useWorkerTestEnv,
  waitFor,
} from './helpers';

const t = useWorkerTestEnv();

const relayWith = (enqueue: Enqueue) =>
  relayOutboxBatch({ ...t.workerDeps(), enqueue, retryPolicy: TEST_RETRY_POLICY });

async function eventIds(type: string): Promise<string[]> {
  const result = await t.pool.query<{ id: string }>(
    'SELECT id FROM outbox_events WHERE type = $1 ORDER BY created_at',
    [type],
  );
  return result.rows.map((row) => row.id);
}

describe('outbox relay', () => {
  it('publishes each event as one job with jobId = event id and marks it published', async () => {
    const order = await t.paidOrder();
    await t.requestRefund(order.id);
    expect(await unpublishedEvents(t.pool)).toBe(3);

    expect(await relayWith(t.producer().enqueue)).toBe(3);

    expect(await unpublishedEvents(t.pool)).toBe(0);
    const [created] = await eventIds('ORDER_CREATED');
    const expiry = await t.queue('order-expiry').getJob(created ?? '');
    expect(expiry?.name).toBe('expire-order');
    expect(expiry?.data).toEqual({ orderId: order.id, expiresAt: order.expiresAt });
    expect(await expiry?.getState()).toBe('delayed');
    const [paid] = await eventIds('PAYMENT_SUCCEEDED');
    const email = await t.queue('email').getJob(paid ?? '');
    expect(email?.data).toEqual({
      orderId: order.id,
      notificationId: (await notificationOf(t.pool, order.id)).id,
    });
    const [refund] = await eventIds('REFUND_REQUESTED');
    expect((await t.queue('refunds').getJob(refund ?? ''))?.name).toBe('process-refund');
  });

  it('NFR-12 publishing an event again does not create a second job', async () => {
    await t.paidOrder();
    const producer = t.producer();
    await relayWith(producer.enqueue);
    await t.pool.query('UPDATE outbox_events SET published_at = NULL');

    expect(await relayWith(producer.enqueue)).toBe(2);

    expect(await t.queue('order-expiry').getJobCountByTypes('delayed', 'wait')).toBe(1);
    expect(await t.queue('email').getJobCountByTypes('delayed', 'wait')).toBe(1);
  });

  it('NFR-12 a re-published PAYMENT_SUCCEEDED event still sends one email', async () => {
    const mailer = new FakeMailer();
    t.startWorker({ mailer });
    const order = await t.paidOrder();
    await waitFor('email sent', async () => (await notificationOf(t.pool, order.id)).sentAt);

    await t.pool.query(`UPDATE outbox_events SET published_at = NULL`);
    await waitFor('events published again', async () => (await unpublishedEvents(t.pool)) === 0);
    await waitFor(
      'email queue drained',
      async () => (await t.queue('email').getJobCountByTypes('wait', 'active', 'delayed')) === 0,
    );

    expect(mailer.delivered).toHaveLength(1);
  });

  it('AC-12-3 Redis down: the transaction rolls back and the events stay unpublished', async () => {
    await t.paidOrder();
    const real = t.producer();
    let calls = 0;
    // The first job reaches Redis, then Redis goes away.
    const failing: Enqueue = async (job) => {
      calls += 1;
      if (calls > 1)
        throw new Error("Stream isn't writeable and enableOfflineQueue options is false");
      await real.enqueue(job);
    };

    await expect(relayWith(failing)).rejects.toThrow("Stream isn't writeable");
    expect(await unpublishedEvents(t.pool)).toBe(2);

    // Redis is back: both are published, and the job that already got through is not doubled.
    expect(await relayWith(real.enqueue)).toBe(2);
    expect(await unpublishedEvents(t.pool)).toBe(0);
    expect(await t.queue('order-expiry').getJobCountByTypes('delayed', 'wait')).toBe(1);
    expect(await t.queue('email').getJobCountByTypes('delayed', 'wait')).toBe(1);
  });

  it('NFR-13 two relays at the same time publish every event exactly once (SKIP LOCKED)', async () => {
    await t.seed();
    for (let i = 0; i < 6; i += 1) await t.createOrder();
    const published: string[] = [];
    const slowEnqueue: Enqueue = async (job: JobSpec) => {
      published.push(job.opts.jobId);
      await new Promise((resolve) => setTimeout(resolve, 10));
    };

    const counts = await Promise.all([relayWith(slowEnqueue), relayWith(slowEnqueue)]);

    expect(counts[0] + counts[1]).toBe(6);
    expect(new Set(published).size).toBe(6);
    expect(published).toHaveLength(6);
    expect(await unpublishedEvents(t.pool)).toBe(0);
  });

  it('leaves a malformed event unpublished, logs it and publishes the others', async () => {
    await t.seed();
    await t.createOrder();
    await t.pool.query(
      `INSERT INTO outbox_events (type, aggregate_id, payload, created_at)
       VALUES ('ORDER_CREATED', gen_random_uuid(), '{"orderId": "x"}', now())`,
    );

    expect(await relayWith(t.producer().enqueue)).toBe(1);

    expect(await unpublishedEvents(t.pool)).toBe(1);
    expect(
      t.logs.some(
        (entry) =>
          entry.level === LOG_LEVEL_ERROR &&
          entry.msg === 'Malformed outbox event left unpublished',
      ),
    ).toBe(true);
    expect(await countRows(t.pool, 'outbox_events', 'published_at IS NOT NULL')).toBe(1);
  });
});
