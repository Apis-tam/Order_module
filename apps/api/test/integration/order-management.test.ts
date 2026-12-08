import { expireOrder } from '@fena/db';
import { clockAt, customerFixture, productFixture } from '@fena/db/test-support';
import type { ApiErrorBody, OrderDetailsDto, OrderSummaryDto } from '@fena/shared';
import { describe, expect, it } from 'vitest';
import { useTestApi } from './helpers';

const t = useTestApi();

const c = customerFixture({ id: 'c', email: 'c@example.com' });
const other = customerFixture({ id: 'o', email: 'o@example.com' });

async function seed() {
  await t.seed({ customers: [c, other], products: [productFixture({ id: 'p' })] });
}

function newOrder(email = 'c@example.com') {
  return t.createOrder({ email, items: [{ productId: 'p', quantity: 1 }] });
}

async function details(orderId: string): Promise<OrderDetailsDto> {
  const response = await t.http().get(`/api/orders/${orderId}`);
  return (response.body as { order: OrderDetailsDto }).order;
}

describe('order list (BR-14)', () => {
  it("AC-14-1 lists all of a customer's orders, newest first, with the summary fields", async () => {
    await seed();
    const created: OrderDetailsDto[] = [];
    for (let i = 0; i < 3; i += 1) {
      created.push(await newOrder());
      t.clock.advanceSeconds(10);
    }
    await newOrder('o@example.com');
    const response = await t.http().get('/api/orders').query({ email: ' C@example.com ' });
    expect(response.status).toBe(200);
    const orders = (response.body as { orders: OrderSummaryDto[] }).orders;
    expect(orders.map((o) => o.id)).toEqual(created.map((o) => o.id).reverse());
    expect(orders[0]).toEqual({
      id: created[2]?.id,
      createdAt: created[2]?.createdAt,
      expiresAt: created[2]?.expiresAt,
      currency: 'GBP',
      totalMinor: created[2]?.totals.totalMinor,
      paymentStatus: 'pending',
      orderStatus: 'awaiting_payment',
      failedPaymentAttempts: 0,
    });
  });

  it('A10 the list shows how many simulated payments failed', async () => {
    await seed();
    const order = await newOrder();
    for (let i = 0; i < 2; i += 1) {
      await t.http().post(`/api/orders/${order.id}/payments`).send({ outcome: 'failure' });
    }
    await t.http().post(`/api/orders/${order.id}/payments`).send({ outcome: 'success' });
    const response = await t.http().get('/api/orders').query({ email: 'c@example.com' });
    const [summary] = (response.body as { orders: OrderSummaryDto[] }).orders;
    expect(summary).toMatchObject({ paymentStatus: 'paid', failedPaymentAttempts: 2 });
  });

  it('AC-14-2 a known email without orders gets an empty list (200)', async () => {
    await seed();
    const response = await t.http().get('/api/orders').query({ email: 'c@example.com' });
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ orders: [] });
  });

  it('AC-14-3 an unknown email is 404', async () => {
    await seed();
    const response = await t.http().get('/api/orders').query({ email: 'nobody@example.com' });
    expect(response.status).toBe(404);
    expect((response.body as ApiErrorBody).error.code).toBe('CUSTOMER_NOT_FOUND');
  });

  it.each([{}, { email: '' }])(
    'AC-14-9 a list request without an email is 422 (%j)',
    async (query) => {
      const response = await t.http().get('/api/orders').query(query);
      expect(response.status).toBe(422);
      expect((response.body as ApiErrorBody).error.code).toBe('VALIDATION_FAILED');
    },
  );
});

describe('available actions (BR-14, section 6.3)', () => {
  it('AC-14-5 each payment status offers only the actions of section 6.3', async () => {
    await seed();
    const pending = await newOrder();
    expect((await details(pending.id)).availableActions).toEqual([
      'simulate_payment_success',
      'simulate_payment_failure',
    ]);

    await t.http().post(`/api/orders/${pending.id}/payments`).send({ outcome: 'success' });
    expect((await details(pending.id)).availableActions).toEqual(['request_refund']);

    await t.http().post(`/api/orders/${pending.id}/refund`).send({});
    expect((await details(pending.id)).availableActions).toEqual([]);

    await t.pool.query(
      `UPDATE orders SET payment_status = 'refunded', order_status = 'refunded' WHERE id = $1`,
      [pending.id],
    );
    expect((await details(pending.id)).availableActions).toEqual([]);

    const expiring = await newOrder();
    await expireOrder(t.pool, expiring.id, clockAt(expiring.expiresAt));
    const expired = await details(expiring.id);
    expect([expired.paymentStatus, expired.orderStatus]).toEqual(['expired', 'cancelled']);
    expect(expired.availableActions).toEqual([]);
  });

  it('BR-10 BR-14 order details report the confirmation email: none before payment, pending after', async () => {
    await seed();
    const order = await newOrder();
    expect((await details(order.id)).confirmationEmail).toBeNull();

    await t.http().post(`/api/orders/${order.id}/payments`).send({ outcome: 'failure' });
    expect((await details(order.id)).confirmationEmail).toBeNull();

    await t.http().post(`/api/orders/${order.id}/payments`).send({ outcome: 'success' });
    expect((await details(order.id)).confirmationEmail).toEqual({
      status: 'pending',
      attempts: 0,
      lastError: null,
      sentAt: null,
    });
  });

  it('AC-14-6 (API part) a pending order carries expiresAt and the server time for the countdown', async () => {
    await seed();
    const order = await newOrder();
    t.clock.advanceSeconds(125);
    const shown = await details(order.id);
    expect(Date.parse(shown.expiresAt) - Date.parse(shown.serverTime)).toBe(475_000);
  });
});
