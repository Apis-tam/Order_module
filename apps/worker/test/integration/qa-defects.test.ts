// QA evidence: tests named DEFECT-<n> fail on the current code on purpose. Each one describes the
// expected behaviour (docs/requirements.md) of a defect found by the qa-engineer; see
// docs/qa-report.md. Do not "fix" these tests; fix the product code.
import { createPool } from '@fena/db';
import { describe, expect, it } from 'vitest';
import { startProcessors } from '../../src/bullmq';
import { relayOutboxBatch } from '../../src/outbox-relay';
import {
  notificationOf,
  refundOf,
  statusesOf,
  TEST_RETRY_POLICY,
  useWorkerTestEnv,
  waitFor,
} from './helpers';

const t = useWorkerTestEnv();

/** Nothing listens on port 1: PostgreSQL is "down" for whoever uses this URL. */
const UNREACHABLE_DATABASE_URL = 'postgres://postgres:postgres@127.0.0.1:1/fena_test';

/** Publishes every outbox event (the relay ran while PostgreSQL was still up). */
async function publishOutbox(): Promise<void> {
  const producer = t.producer();
  await producer.waitUntilReady();
  await relayOutboxBatch({
    pool: t.pool,
    clock: t.clock.read,
    logger: t.workerDeps().logger,
    enqueue: producer.enqueue,
    retryPolicy: TEST_RETRY_POLICY,
  });
}

/**
 * The BullMQ processors run while PostgreSQL is unreachable, until every published job of
 * `queueName` has used up its attempts (a database outage longer than the retry schedule:
 * about 15 s with the default RETRY_BACKOFF_MS=1000 and 5 attempts).
 */
async function processWhileDatabaseIsDown(queueName: 'email' | 'refunds'): Promise<void> {
  const unreachable = createPool(UNREACHABLE_DATABASE_URL, { connectionTimeoutMillis: 500 });
  const processors = startProcessors(t.workerDeps({ pool: unreachable }), t.redis, 1000);
  const queue = t.queue(queueName);
  try {
    await waitFor(`${queueName} job failed for good`, async () =>
      (await queue.getFailedCount()) === 1 ? true : undefined,
    );
  } finally {
    await processors.close();
    await unreachable.end();
  }
}

/** Polls `read` for up to `ms`, returning the last value seen once `done` holds or time is up. */
async function settleWithin<T>(ms: number, read: () => Promise<T>, done: (v: T) => boolean) {
  const deadline = Date.now() + ms;
  let value = await read();
  while (!done(value) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    value = await read();
  }
  return value;
}

describe('QA defects: background jobs and a temporary PostgreSQL outage (NFR-11, PDF §5)', () => {
  it('DEFECT-1 NFR-11 BR-12 a confirmation email whose job ran during a PostgreSQL outage is sent after the database recovers', async () => {
    const order = await t.paidOrder();
    await publishOutbox();

    await processWhileDatabaseIsDown('email');
    // PostgreSQL is reachable again and the whole worker runs (relay, sweeper, processors).
    t.startWorker();

    const notification = await settleWithin(
      3000,
      () => notificationOf(t.pool, order.id),
      (n) => n.status !== 'pending',
    );
    // Expected: the email is delivered after recovery (NFR-11). At the very least the row must
    // not stay `pending` forever, because the documented re-send script only re-queues `failed`
    // rows (R9, NFR-18). Actual: the job is gone and the row stays `pending` with 0 attempts.
    expect(notification.status).toBe('sent');
  });

  it('DEFECT-1 NFR-11 R8 a refund whose job ran during a PostgreSQL outage completes after the database recovers', async () => {
    const order = await t.paidOrder();
    await t.requestRefund(order.id);
    await publishOutbox();

    await processWhileDatabaseIsDown('refunds');
    t.startWorker();

    const refund = await settleWithin(
      3000,
      () => refundOf(t.pool, order.id),
      (r) => r.status !== 'pending',
    );
    // Expected (NFR-11, AC-13-7): the refund completes after recovery and the order is refunded.
    // Actual: the refund row stays `pending`, the order stays refund_pending/confirmed for good,
    // and there is no tool that re-queues it.
    expect(refund.status).toBe('succeeded');
    expect(await statusesOf(t.pool, order.id)).toEqual({ payment: 'refunded', order: 'refunded' });
  });
});
