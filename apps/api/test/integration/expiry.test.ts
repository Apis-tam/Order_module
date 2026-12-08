import { expireOrder } from '@fena/db';
import { clockAt, customerFixture, productFixture } from '@fena/db/test-support';
import type { OrderDetailsDto } from '@fena/shared';
import { describe, expect, it } from 'vitest';
import { countersOf, countRows, couponStateOf, statusesOf, stockOf, useTestApi } from './helpers';

// T4 (expireOrder in @fena/db) at the database level. The worker's delayed job and sweeper that
// call it are built in run 2.

const t = useTestApi();

const customer = customerFixture({
  id: 'c',
  email: 'c@example.com',
  discountCoupons: [{ code: 'ALL10', expired: false, discountPercentage: 10, category: null }],
});

async function orderOf(
  product: Parameters<typeof productFixture>[0],
  quantity: number,
  couponCode?: string,
): Promise<OrderDetailsDto> {
  await t.seed({ customers: [customer], products: [productFixture({ id: 'p', ...product })] });
  return t.createOrder({
    email: 'c@example.com',
    items: [{ productId: 'p', quantity }],
    ...(couponCode === undefined ? {} : { couponCode }),
  });
}

describe('expireOrder (T4)', () => {
  it('does nothing before expiresAt', async () => {
    const order = await orderOf({ inStock: 5 }, 3);
    const justBefore = new Date(Date.parse(order.expiresAt) - 1);
    expect(await expireOrder(t.pool, order.id, clockAt(justBefore))).toBe(false);
    expect(await statusesOf(t.pool, order.id)).toEqual({
      payment: 'pending',
      order: 'awaiting_payment',
    });
  });

  it('AC-8-4 returns the reserved stock (5 -> 2 -> 5)', async () => {
    const order = await orderOf({ inStock: 5 }, 3);
    expect(await stockOf(t.pool, 'p')).toBe(2);
    expect(await expireOrder(t.pool, order.id, clockAt(order.expiresAt))).toBe(true);
    expect(await statusesOf(t.pool, order.id)).toEqual({ payment: 'expired', order: 'cancelled' });
    expect(await stockOf(t.pool, 'p')).toBe(5);
  });

  it('AC-8-5 returns oversold stock (1 -> -2 -> 1)', async () => {
    const order = await orderOf({ inStock: 1, allowSellingWhenOutOfStock: true }, 3);
    expect(await stockOf(t.pool, 'p')).toBe(-2);
    await expireOrder(t.pool, order.id, clockAt(order.expiresAt));
    expect(await stockOf(t.pool, 'p')).toBe(1);
  });

  it('AC-8-6 releases the coupon', async () => {
    const order = await orderOf({}, 1, 'ALL10');
    expect(await couponStateOf(t.pool, 'c', 'ALL10')).toBe('reserved');
    await expireOrder(t.pool, order.id, clockAt(order.expiresAt));
    expect(await couponStateOf(t.pool, 'c', 'ALL10')).toBe('available');
  });

  it('AC-8-7 adds 1 to abandonedOrdersCount exactly once, even when run twice', async () => {
    const order = await orderOf({ inStock: 5 }, 3);
    const clock = clockAt(order.expiresAt);
    expect(await expireOrder(t.pool, order.id, clock)).toBe(true);
    expect(await expireOrder(t.pool, order.id, clock)).toBe(false);
    expect((await countersOf(t.pool, 'c')).abandoned).toBe(1);
    expect(await stockOf(t.pool, 'p')).toBe(5);
  });

  it('AC-9-4 two concurrent expiries apply T4 once', async () => {
    const order = await orderOf({ inStock: 5 }, 3, 'ALL10');
    const clock = clockAt(order.expiresAt);
    const results = await Promise.all([
      expireOrder(t.pool, order.id, clock),
      expireOrder(t.pool, order.id, clock),
    ]);
    expect(results.sort()).toEqual([false, true]);
    expect((await countersOf(t.pool, 'c')).abandoned).toBe(1);
    expect(await stockOf(t.pool, 'p')).toBe(5);
  });

  it('AC-8-11 an order paid before expiresAt is not changed by the scheduled expiry', async () => {
    const order = await orderOf({ inStock: 5 }, 3, 'ALL10');
    await t.http().post(`/api/orders/${order.id}/payments`).send({ outcome: 'success' });
    expect(await expireOrder(t.pool, order.id, clockAt(order.expiresAt))).toBe(false);
    expect(await statusesOf(t.pool, order.id)).toEqual({ payment: 'paid', order: 'confirmed' });
    expect(await stockOf(t.pool, 'p')).toBe(2);
    expect(await couponStateOf(t.pool, 'c', 'ALL10')).toBe('used');
    expect(await countersOf(t.pool, 'c')).toEqual({ completed: 1, abandoned: 0 });
  });

  it('AC-8-10 payment racing expiry: exactly one outcome, never a mix', async () => {
    const outcomes = new Set<string>();
    for (let round = 0; round < 10; round += 1) {
      const productId = `race-${round}`;
      await t.seed({
        customers: round === 0 ? [customer] : [],
        products: [productFixture({ id: productId, inStock: 5 })],
      });
      // Free the coupon from the previous round's order (if it was paid, the coupon is used).
      await t.pool.query(`UPDATE coupons SET state = 'available', order_id = NULL`);
      t.clock.set('2026-12-06T10:00:00.000Z');
      const order = await t.createOrder({
        email: 'c@example.com',
        couponCode: 'ALL10',
        items: [{ productId, quantity: 3 }],
      });
      const before = await countersOf(t.pool, 'c');
      // The API still sees the window open; the worker sees it closed.
      t.clock.set(new Date(Date.parse(order.expiresAt) - 1));

      const [payment, expired] = await Promise.all([
        t.http().post(`/api/orders/${order.id}/payments`).send({ outcome: 'success' }),
        expireOrder(t.pool, order.id, clockAt(order.expiresAt)),
      ]);

      const after = await countersOf(t.pool, 'c');
      const statuses = await statusesOf(t.pool, order.id);
      const stock = await stockOf(t.pool, productId);
      const coupon = await couponStateOf(t.pool, 'c', 'ALL10');
      const emails = await countRows(t.pool, 'notifications', 'order_id = $1', [order.id]);
      if (payment.status === 200) {
        outcomes.add('paid');
        expect(expired).toBe(false);
        expect(statuses).toEqual({ payment: 'paid', order: 'confirmed' });
        expect([stock, coupon, emails]).toEqual([2, 'used', 1]);
        expect(after).toEqual({ completed: before.completed + 1, abandoned: before.abandoned });
      } else {
        outcomes.add('expired');
        expect(payment.status).toBe(409);
        expect(expired).toBe(true);
        expect(statuses).toEqual({ payment: 'expired', order: 'cancelled' });
        expect([stock, coupon, emails]).toEqual([5, 'available', 0]);
        expect(after).toEqual({ completed: before.completed, abandoned: before.abandoned + 1 });
      }
    }
    expect(outcomes.size).toBeGreaterThan(0);
  });
});
