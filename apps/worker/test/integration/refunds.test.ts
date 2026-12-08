import { describe, expect, it } from 'vitest';
import type { RefundProvider, RefundRequest } from '../../src/refunds/provider';
import { simulatedRefundProvider } from '../../src/refunds/provider';
import {
  countersOf,
  countRows,
  couponStateOf,
  LOG_LEVEL_ERROR,
  refundOf,
  scriptedRandom,
  statusesOf,
  stockOf,
  TEST_RETRY_POLICY,
  useWorkerTestEnv,
  waitFor,
} from './helpers';

const t = useWorkerTestEnv();

const REFUND_PENDING = { payment: 'refund_pending', order: 'confirmed' };
const REFUNDED = { payment: 'refunded', order: 'refunded' };

const settled = (orderId: string) => async () => {
  const refund = await refundOf(t.pool, orderId);
  return refund.status === 'pending' ? undefined : refund;
};

/** Records every provider call with the order statuses at that moment. */
function observed(provider: RefundProvider) {
  const calls: { request: RefundRequest; statuses: unknown }[] = [];
  const observing: RefundProvider = async (request) => {
    calls.push({ request, statuses: await statusesOf(t.pool, request.orderId) });
    await provider(request);
  };
  return { calls, provider: observing };
}

async function refundRequestedOrder() {
  await t.seed();
  const order = await t.createOrder({
    items: [{ productId: 'p', quantity: 3 }],
    couponCode: 'ALL10',
  });
  await t.pay(order.id);
  await t.requestRefund(order.id);
  return order;
}

describe('refund processing', () => {
  it('AC-13-2 AC-13-6 success on the first attempt: refunded, amount = order total, nothing else changes', async () => {
    const order = await refundRequestedOrder();
    const { calls, provider } = observed(simulatedRefundProvider(0, Math.random));
    t.startWorker({ refundProvider: provider });

    const refund = await waitFor('refund settled', settled(order.id));

    expect(refund).toMatchObject({ status: 'succeeded', attempts: 1, lastError: null });
    expect(refund.amountMinor).toBe(order.totals.totalMinor);
    expect(calls.map((call) => call.request)).toEqual([
      {
        refundId: refund.id,
        orderId: order.id,
        amountMinor: order.totals.totalMinor,
        currency: 'GBP',
      },
    ]);
    expect(await statusesOf(t.pool, order.id)).toEqual(REFUNDED);
    expect(await stockOf(t.pool, 'p')).toBe(7);
    expect(await couponStateOf(t.pool, 'c', 'ALL10')).toBe('used');
    expect(await countersOf(t.pool, 'c')).toEqual({ completed: 1, abandoned: 0 });
  });

  it('AC-13-10 transient failures: retried while refund_pending, then refunded after N + 1 attempts', async () => {
    const order = await refundRequestedOrder();
    // REFUND_FAILURE_RATE 0.5 with a scripted random source: fail, fail, then succeed.
    const { calls, provider } = observed(
      simulatedRefundProvider(0.5, scriptedRandom([0, 0, 0.99])),
    );
    t.startWorker({ refundProvider: provider });

    const refund = await waitFor('refund settled', settled(order.id));

    expect(refund).toMatchObject({
      status: 'succeeded',
      attempts: 3,
      lastError: 'Simulated refund provider failure (REFUND_FAILURE_RATE)',
    });
    expect(calls.map((call) => call.statuses)).toEqual([
      REFUND_PENDING,
      REFUND_PENDING,
      REFUND_PENDING,
    ]);
    expect(await statusesOf(t.pool, order.id)).toEqual(REFUNDED);
    expect(await countRows(t.pool, 'refunds', `status = 'succeeded'`)).toBe(1);
  });

  it('AC-13-11 AC-13-12 REFUND_FAILURE_RATE = 1: refund failed, order stays refund_pending, error logged', async () => {
    const order = await refundRequestedOrder();
    const retryPolicy = { ...TEST_RETRY_POLICY, refundMaxAttempts: 3 };
    t.startWorker({
      refundProvider: simulatedRefundProvider(1, Math.random),
      settings: { ...t.workerDeps().settings, retryPolicy },
    });

    const refund = await waitFor('refund settled', settled(order.id));

    expect(refund).toMatchObject({
      status: 'failed',
      attempts: 3,
      lastError: 'Simulated refund provider failure (REFUND_FAILURE_RATE)',
    });
    expect(await statusesOf(t.pool, order.id)).toEqual(REFUND_PENDING);
    expect(
      t.logs.some(
        (entry) =>
          entry.level === LOG_LEVEL_ERROR &&
          entry.refundId === refund.id &&
          entry.msg.includes('manual follow-up'),
      ),
    ).toBe(true);
    // AC-13-12: asking again is refused and creates no second refund record.
    const again = await t.http().post(`/api/orders/${order.id}/refund`).send();
    expect(again.status).toBe(409);
    expect(await countRows(t.pool, 'refunds')).toBe(1);
  });

  it('AC-13-7 the worker was down while the order was refund_pending: the refund completes when it starts', async () => {
    const order = await refundRequestedOrder();
    expect(await statusesOf(t.pool, order.id)).toEqual(REFUND_PENDING);

    t.startWorker();

    expect((await waitFor('refund settled', settled(order.id))).status).toBe('succeeded');
    expect(await statusesOf(t.pool, order.id)).toEqual(REFUNDED);
  });

  it('R8 NFR-12 a second delivery of the refund job never refunds twice', async () => {
    const order = await refundRequestedOrder();
    const { calls, provider } = observed(simulatedRefundProvider(0, Math.random));
    t.startWorker({ refundProvider: provider });
    const refund = await waitFor('refund settled', settled(order.id));

    await t.producer().enqueue({
      queue: 'refunds',
      name: 'process-refund',
      data: { orderId: order.id, refundId: refund.id },
      opts: {
        jobId: 'redelivery',
        delay: 0,
        attempts: 1,
        backoff: { type: 'exponential', delay: 10 },
      },
    });
    const job = await waitFor('redelivery done', async () => {
      const found = await t.queue('refunds').getJob('redelivery');
      return (await found?.isCompleted()) === true ? found : undefined;
    });

    expect(job.returnvalue).toEqual({ kind: 'skipped', reason: 'refund is already succeeded' });
    expect(calls).toHaveLength(1);
    expect(await statusesOf(t.pool, order.id)).toEqual(REFUNDED);
  });
});
