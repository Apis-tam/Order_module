import { expireOrder } from '@fena/db';
import { clockAt, customerFixture, productFixture } from '@fena/db/test-support';
import type { ApiErrorBody, OrderDetailsDto, PaymentResultDto } from '@fena/shared';
import { describe, expect, it } from 'vitest';
import {
  countersOf,
  countRows,
  couponStateOf,
  statusesOf,
  stockOf,
  UNKNOWN_ORDER_ID,
  useTestApi,
} from './helpers';

const t = useTestApi();

const customer = customerFixture({
  id: 'c',
  email: 'c@example.com',
  completedOrdersCount: 2,
  discountCoupons: [{ code: 'ALL10', expired: false, discountPercentage: 10, category: null }],
});
const product = productFixture({ id: 'p', inStock: 5 });

async function pendingOrder(withCoupon = true): Promise<OrderDetailsDto> {
  await t.seed({ customers: [customer], products: [product] });
  return t.createOrder({
    email: 'c@example.com',
    items: [{ productId: 'p', quantity: 3 }],
    ...(withCoupon ? { couponCode: 'ALL10' } : {}),
  });
}

function pay(orderId: string, outcome: 'success' | 'failure') {
  return t.http().post(`/api/orders/${orderId}/payments`).send({ outcome });
}

async function attemptsOf(orderId: string): Promise<string[]> {
  const result = await t.pool.query<{ outcome: string }>(
    'SELECT outcome FROM payment_attempts WHERE order_id = $1 ORDER BY id',
    [orderId],
  );
  return result.rows.map((r) => r.outcome);
}

describe('simulated payments (BR-7)', () => {
  it('AC-7-1 a successful payment confirms the order, uses the coupon, counts, and queues one email', async () => {
    const order = await pendingOrder();
    const response = await pay(order.id, 'success');
    expect(response.status).toBe(200);
    const body = response.body as PaymentResultDto;
    expect(body.attempt.outcome).toBe('success');
    expect([body.order.paymentStatus, body.order.orderStatus]).toEqual(['paid', 'confirmed']);
    expect(body.order.availableActions).toEqual(['request_refund']);
    expect(await attemptsOf(order.id)).toEqual(['success']);
    expect(await couponStateOf(t.pool, 'c', 'ALL10')).toBe('used');
    expect((await countersOf(t.pool, 'c')).completed).toBe(3);
    const notifications = await t.pool.query<{ recipient: string; status: string }>(
      'SELECT recipient, status FROM notifications WHERE order_id = $1',
      [order.id],
    );
    expect(notifications.rows).toEqual([{ recipient: 'c@example.com', status: 'pending' }]);
    expect(
      await countRows(t.pool, 'outbox_events', `type = 'PAYMENT_SUCCEEDED' AND aggregate_id = $1`, [
        order.id,
      ]),
    ).toBe(1);
  });

  it('AC-7-2 a failed payment is recorded and changes nothing else', async () => {
    const order = await pendingOrder();
    const response = await pay(order.id, 'failure');
    expect(response.status).toBe(200);
    const body = response.body as PaymentResultDto;
    expect(body.attempt.outcome).toBe('failed');
    expect(body.order).toMatchObject({
      paymentStatus: 'pending',
      orderStatus: 'awaiting_payment',
      expiresAt: order.expiresAt,
    });
    expect(await attemptsOf(order.id)).toEqual(['failed']);
    expect(await stockOf(t.pool, 'p')).toBe(2);
    expect(await couponStateOf(t.pool, 'c', 'ALL10')).toBe('reserved');
    expect(await countersOf(t.pool, 'c')).toEqual({ completed: 2, abandoned: 0 });
    expect(await countRows(t.pool, 'notifications')).toBe(0);
  });

  it('AC-7-3 a success after a failure: history failed then success, one count, one email', async () => {
    const order = await pendingOrder();
    await pay(order.id, 'failure');
    t.clock.advanceSeconds(60);
    const response = await pay(order.id, 'success');
    expect(response.status).toBe(200);
    expect((response.body as PaymentResultDto).order.paymentAttempts.map((a) => a.outcome)).toEqual(
      ['failed', 'success'],
    );
    expect((await countersOf(t.pool, 'c')).completed).toBe(3);
    expect(await countRows(t.pool, 'notifications')).toBe(1);
  });

  it.each(['paid', 'refund_pending', 'refunded'])(
    'AC-7-4 a payment on a %s order is 409 and changes nothing',
    async (status) => {
      const order = await pendingOrder();
      await pay(order.id, 'success');
      // Put the order into the status under test directly (refund completion is the worker's).
      const orderStatus = status === 'refunded' ? 'refunded' : 'confirmed';
      await t.pool.query('UPDATE orders SET payment_status = $2, order_status = $3 WHERE id = $1', [
        order.id,
        status,
        orderStatus,
      ]);
      for (const outcome of ['success', 'failure'] as const) {
        const response = await pay(order.id, outcome);
        expect(response.status).toBe(409);
        expect((response.body as ApiErrorBody).error.code).toBe('ACTION_NOT_ALLOWED');
      }
      expect(await statusesOf(t.pool, order.id)).toEqual({ payment: status, order: orderStatus });
      expect(await attemptsOf(order.id)).toEqual(['success']);
      expect((await countersOf(t.pool, 'c')).completed).toBe(3);
    },
  );

  it('AC-7-5 two concurrent successful payments: exactly one 200 and one 409, one count, one email', async () => {
    const order = await pendingOrder();
    const responses = await Promise.all([pay(order.id, 'success'), pay(order.id, 'success')]);
    expect(responses.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await countersOf(t.pool, 'c')).completed).toBe(3);
    expect(await countRows(t.pool, 'notifications')).toBe(1);
    expect(await attemptsOf(order.id)).toEqual(['success']);
  });

  it('AC-7-6 a payment on an unknown order is 404', async () => {
    const response = await pay(UNKNOWN_ORDER_ID, 'success');
    expect(response.status).toBe(404);
    expect((response.body as ApiErrorBody).error.code).toBe('ORDER_NOT_FOUND');
  });

  it('rejects an invalid outcome with 422 and records nothing', async () => {
    const order = await pendingOrder();
    const response = await t
      .http()
      .post(`/api/orders/${order.id}/payments`)
      .send({ outcome: 'maybe' });
    expect(response.status).toBe(422);
    expect(await attemptsOf(order.id)).toEqual([]);
  });

  it('AC-8-8 a payment on an expired order is 409 and changes nothing', async () => {
    const order = await pendingOrder();
    await expireOrder(t.pool, order.id, clockAt(order.expiresAt));
    t.clock.set(order.expiresAt);
    for (const outcome of ['success', 'failure'] as const) {
      const response = await pay(order.id, outcome);
      expect(response.status).toBe(409);
      expect((response.body as ApiErrorBody).error.code).toBe('ACTION_NOT_ALLOWED');
    }
    expect(await statusesOf(t.pool, order.id)).toEqual({ payment: 'expired', order: 'cancelled' });
    expect(await attemptsOf(order.id)).toEqual([]);
  });

  it('AC-8-9 a payment at or after expiresAt is 409 even before the expiry job ran', async () => {
    const order = await pendingOrder();
    t.clock.set(order.expiresAt);
    const response = await pay(order.id, 'success');
    expect(response.status).toBe(409);
    expect((response.body as ApiErrorBody).error.code).toBe('PAYMENT_WINDOW_CLOSED');
    expect(await statusesOf(t.pool, order.id)).toEqual({
      payment: 'pending',
      order: 'awaiting_payment',
    });
    expect(await attemptsOf(order.id)).toEqual([]);

    const details = await t.http().get(`/api/orders/${order.id}`);
    expect((details.body as { order: OrderDetailsDto }).order.availableActions).toEqual([]);
  });

  it('AC-8-9 boundary: one millisecond before expiresAt the payment is accepted', async () => {
    const order = await pendingOrder();
    t.clock.set(new Date(Date.parse(order.expiresAt) - 1));
    expect((await pay(order.id, 'success')).status).toBe(200);
  });

  it('AC-11-1 the payment response does not wait for the email: the order is paid and the email is only queued', async () => {
    const order = await pendingOrder(false);
    const response = await pay(order.id, 'success');
    expect(response.status).toBe(200);
    expect((response.body as PaymentResultDto).order.paymentStatus).toBe('paid');
    expect(await countRows(t.pool, 'notifications', `status = 'pending'`)).toBe(1);
  });
});
