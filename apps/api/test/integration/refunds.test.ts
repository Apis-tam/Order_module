import { expireOrder } from '@fena/db';
import { clockAt, customerFixture, productFixture } from '@fena/db/test-support';
import type { ApiErrorBody, OrderDetailsDto } from '@fena/shared';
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
  discountCoupons: [{ code: 'ALL10', expired: false, discountPercentage: 10, category: null }],
});

async function paidOrder(): Promise<OrderDetailsDto> {
  await t.seed({ customers: [customer], products: [productFixture({ id: 'p', inStock: 5 })] });
  const order = await t.createOrder({
    email: 'c@example.com',
    couponCode: 'ALL10',
    items: [{ productId: 'p', quantity: 3 }],
  });
  const paid = await t.http().post(`/api/orders/${order.id}/payments`).send({ outcome: 'success' });
  expect(paid.status).toBe(200);
  return order;
}

function refund(orderId: string, body: object = {}) {
  return t.http().post(`/api/orders/${orderId}/refund`).send(body);
}

function codeOf(body: unknown) {
  return (body as ApiErrorBody).error.code;
}

describe('refund requests (BR-13, request part)', () => {
  it('AC-13-1 a refund of a paid order is accepted with 202: refund_pending / confirmed', async () => {
    const order = await paidOrder();
    const response = await refund(order.id);
    expect(response.status).toBe(202);
    const body = (response.body as { order: OrderDetailsDto }).order;
    expect([body.paymentStatus, body.orderStatus]).toEqual(['refund_pending', 'confirmed']);
    expect(body.availableActions).toEqual([]);
    expect(body.refund).toMatchObject({ status: 'pending', attempts: 0, lastError: null });
  });

  it('AC-13-1 writes the refund record and a REFUND_REQUESTED event in the same transaction', async () => {
    const order = await paidOrder();
    await refund(order.id);
    const refunds = await t.pool.query<{ id: string; amount: number; currency: string }>(
      'SELECT id, amount_minor AS amount, currency FROM refunds WHERE order_id = $1',
      [order.id],
    );
    expect(refunds.rows).toHaveLength(1);
    const events = await t.pool.query<{ payload: unknown }>(
      `SELECT payload FROM outbox_events WHERE type = 'REFUND_REQUESTED'`,
    );
    expect(events.rows).toEqual([
      { payload: { orderId: order.id, refundId: refunds.rows[0]?.id } },
    ]);
  });

  it('AC-13-3 a refund of a pending order is 409 and changes nothing', async () => {
    await t.seed({ customers: [customer], products: [productFixture({ id: 'p' })] });
    const order = await t.createOrder({
      email: 'c@example.com',
      items: [{ productId: 'p', quantity: 1 }],
    });
    const response = await refund(order.id);
    expect(response.status).toBe(409);
    expect(codeOf(response.body)).toBe('ACTION_NOT_ALLOWED');
    expect(await statusesOf(t.pool, order.id)).toEqual({
      payment: 'pending',
      order: 'awaiting_payment',
    });
    expect(await countRows(t.pool, 'refunds')).toBe(0);
  });

  it('AC-13-3 a refund of an expired order is 409', async () => {
    await t.seed({ customers: [customer], products: [productFixture({ id: 'p' })] });
    const order = await t.createOrder({
      email: 'c@example.com',
      items: [{ productId: 'p', quantity: 1 }],
    });
    await expireOrder(t.pool, order.id, clockAt(order.expiresAt));
    expect((await refund(order.id)).status).toBe(409);
    expect(await countRows(t.pool, 'refunds')).toBe(0);
  });

  it.each(['refund_pending', 'refunded'])(
    'AC-13-4 a second refund request on a %s order is 409; one refund record',
    async (status) => {
      const order = await paidOrder();
      expect((await refund(order.id)).status).toBe(202);
      if (status === 'refunded') {
        await t.pool.query(
          `UPDATE orders SET payment_status = 'refunded', order_status = 'refunded' WHERE id = $1`,
          [order.id],
        );
      }
      const again = await refund(order.id);
      expect(again.status).toBe(409);
      expect(codeOf(again.body)).toBe('ACTION_NOT_ALLOWED');
      expect(await countRows(t.pool, 'refunds')).toBe(1);
    },
  );

  it('AC-13-5 two concurrent refund requests: one 202, one 409, one refund record', async () => {
    const order = await paidOrder();
    const responses = await Promise.all([refund(order.id), refund(order.id)]);
    expect(responses.map((r) => r.status).sort()).toEqual([202, 409]);
    expect(await countRows(t.pool, 'refunds')).toBe(1);
    expect(await countRows(t.pool, 'outbox_events', `type = 'REFUND_REQUESTED'`)).toBe(1);
  });

  it('AC-13-6 (request part) a refund request returns no stock, keeps the coupon used and changes no counter', async () => {
    const order = await paidOrder();
    const countersBefore = await countersOf(t.pool, 'c');
    await refund(order.id);
    expect(await stockOf(t.pool, 'p')).toBe(2);
    expect(await couponStateOf(t.pool, 'c', 'ALL10')).toBe('used');
    expect(await countersOf(t.pool, 'c')).toEqual(countersBefore);
  });

  it('AC-13-8 the API accepts no refund amount; the refund equals the order total', async () => {
    const order = await paidOrder();
    const withAmount = await refund(order.id, { amountMinor: 1 });
    expect(withAmount.status).toBe(422);
    expect(await countRows(t.pool, 'refunds')).toBe(0);

    const accepted = await refund(order.id);
    const body = (accepted.body as { order: OrderDetailsDto }).order;
    expect(body.refund?.amountMinor).toBe(order.totals.totalMinor);
  });

  it('AC-13-9 a refund of an unknown order is 404', async () => {
    const response = await refund(UNKNOWN_ORDER_ID);
    expect(response.status).toBe(404);
    expect(codeOf(response.body)).toBe('ORDER_NOT_FOUND');
  });

  it('AC-13-12 after the refund failed for good, a new request is 409 and creates no second record', async () => {
    const order = await paidOrder();
    await refund(order.id);
    // T8 is the worker's (run 2); simulate exhausted retries.
    await t.pool.query(
      `UPDATE refunds SET status = 'failed', attempts = 5, last_error = 'provider down'`,
    );
    const again = await refund(order.id);
    expect(again.status).toBe(409);
    expect(await statusesOf(t.pool, order.id)).toEqual({
      payment: 'refund_pending',
      order: 'confirmed',
    });
    expect(await countRows(t.pool, 'refunds')).toBe(1);
  });

  it('AC-11-3 a refund is accepted even when the confirmation email failed', async () => {
    const order = await paidOrder();
    await t.pool.query(
      `UPDATE notifications SET status = 'failed', attempts = 5, last_error = 'smtp down'`,
    );
    expect((await refund(order.id)).status).toBe(202);
  });
});
