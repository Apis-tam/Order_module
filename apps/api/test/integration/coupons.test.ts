import { expireOrder } from '@fena/db';
import { clockAt, customerFixture, productFixture } from '@fena/db/test-support';
import type { ApiErrorBody, OrderDetailsDto } from '@fena/shared';
import { describe, expect, it } from 'vitest';
import { countRows, couponStateOf, stockOf, useTestApi } from './helpers';

const t = useTestApi();

const coupons = [
  { code: 'ALL10', expired: false, discountPercentage: 10, category: null },
  { code: 'FURN10', expired: false, discountPercentage: 10, category: 'furniture' as const },
  { code: 'TECH10', expired: false, discountPercentage: 10, category: 'electronics' as const },
  { code: 'OLD10', expired: true, discountPercentage: 10, category: null },
];
const customerC = customerFixture({ id: 'c', email: 'c@example.com', discountCoupons: coupons });
const customerD = customerFixture({
  id: 'd',
  email: 'd@example.com',
  discountCoupons: [{ code: 'DONLY', expired: false, discountPercentage: 10, category: null }],
});
const chair = productFixture({
  id: 'chair',
  category: 'furniture',
  priceList: { gbpMinor: 12995 },
});
const hub = productFixture({ id: 'hub', category: 'electronics', priceList: { gbpMinor: 2499 } });
const wrap = productFixture({ id: 'wrap', category: null, priceList: { gbpMinor: 850 } });

const mixedItems = [
  { productId: 'chair', quantity: 1 },
  { productId: 'hub', quantity: 1 },
  { productId: 'wrap', quantity: 1 },
];

async function seedAll() {
  await t.seed({ customers: [customerC, customerD], products: [chair, hub, wrap] });
}

function post(body: object) {
  return t
    .http()
    .post('/api/orders')
    .send({ email: 'c@example.com', items: mixedItems, ...body });
}

function errorOf(body: unknown) {
  return (body as ApiErrorBody).error;
}

describe('coupons (BR-3)', () => {
  it('AC-3-1 a coupon without category discounts every line and is reserved by the order', async () => {
    await seedAll();
    const order = await t.createOrder({
      email: 'c@example.com',
      items: mixedItems,
      couponCode: 'ALL10',
    });
    expect(order.lines.map((l) => l.discountMinor)).toEqual([1300, 250, 85]);
    expect(order.coupon).toEqual({ code: 'ALL10', discountPercentage: 10, category: null });
    expect(await couponStateOf(t.pool, 'c', 'ALL10')).toBe('reserved');
  });

  it('AC-3-2 a furniture coupon discounts only the furniture lines', async () => {
    await seedAll();
    const order = await t.createOrder({
      email: 'c@example.com',
      items: mixedItems,
      couponCode: 'FURN10',
    });
    expect(order.lines.map((l) => [l.productId, l.discountMinor])).toEqual([
      ['chair', 1300],
      ['hub', 0],
      ['wrap', 0],
    ]);
  });

  it('AC-3-3 rejects an expired coupon with 422 and reserves no stock', async () => {
    await seedAll();
    const response = await post({ couponCode: 'OLD10' });
    expect(response.status).toBe(422);
    expect(errorOf(response.body).code).toBe('COUPON_EXPIRED');
    expect(await countRows(t.pool, 'orders')).toBe(0);
    expect(await stockOf(t.pool, 'chair')).toBe(100);
  });

  it("AC-3-4 another customer's code gets the same 422 as an unknown code; it stays unchanged", async () => {
    await seedAll();
    const foreign = await post({ couponCode: 'DONLY' });
    const unknown = await post({ couponCode: 'NOPE' });
    expect(foreign.status).toBe(422);
    expect(foreign.body).toEqual(unknown.body);
    expect(errorOf(foreign.body).code).toBe('COUPON_INVALID');
    expect(await couponStateOf(t.pool, 'd', 'DONLY')).toBe('available');
  });

  it('AC-3-5 rejects a code that no customer has with 422', async () => {
    await seedAll();
    const response = await post({ couponCode: 'NOPE' });
    expect(response.status).toBe(422);
    expect(errorOf(response.body).code).toBe('COUPON_INVALID');
  });

  it('AC-3-6 a category coupon without a matching line: 422 with code and a reason naming the category', async () => {
    await seedAll();
    const response = await post({
      couponCode: 'TECH10',
      items: [
        { productId: 'chair', quantity: 1 },
        { productId: 'wrap', quantity: 1 },
      ],
    });
    expect(response.status).toBe(422);
    expect(errorOf(response.body)).toEqual({
      code: 'COUPON_NOT_APPLICABLE',
      message: 'Coupon TECH10 applies only to electronics products, and this order has none.',
      details: { couponCode: 'TECH10', couponCategory: 'electronics' },
    });
    expect(await countRows(t.pool, 'orders')).toBe(0);
    expect(await couponStateOf(t.pool, 'c', 'TECH10')).toBe('available');
    expect(await stockOf(t.pool, 'chair')).toBe(100);
  });

  it('AC-3-7 a coupon reserved by a pending order cannot be used again: 409', async () => {
    await seedAll();
    await t.createOrder({ email: 'c@example.com', items: mixedItems, couponCode: 'ALL10' });
    const response = await post({ couponCode: 'ALL10' });
    expect(response.status).toBe(409);
    expect(errorOf(response.body).code).toBe('COUPON_UNAVAILABLE');
    expect(await countRows(t.pool, 'orders')).toBe(1);
  });

  it('AC-3-8 after the holding order expired, the coupon can be used by a new order', async () => {
    await seedAll();
    const first = await t.createOrder({
      email: 'c@example.com',
      items: mixedItems,
      couponCode: 'ALL10',
    });
    expect(await expireOrder(t.pool, first.id, clockAt(first.expiresAt))).toBe(true);
    t.clock.set(first.expiresAt);
    const second = await t.createOrder({
      email: 'c@example.com',
      items: mixedItems,
      couponCode: 'ALL10',
    });
    const holder = await t.pool.query<{ orderId: string }>(
      `SELECT order_id AS "orderId" FROM coupons WHERE code = 'ALL10'`,
    );
    expect(holder.rows[0]?.orderId).toBe(second.id);
  });

  it.each(['paid', 'refunded'])(
    'AC-3-9 a coupon of a %s order cannot be used again: 409',
    async (state) => {
      await seedAll();
      const first = await t.createOrder({
        email: 'c@example.com',
        items: mixedItems,
        couponCode: 'ALL10',
      });
      await t.http().post(`/api/orders/${first.id}/payments`).send({ outcome: 'success' });
      if (state === 'refunded') {
        await t.http().post(`/api/orders/${first.id}/refund`).send({});
      }
      const response = await post({ couponCode: 'ALL10' });
      expect(response.status).toBe(409);
      expect(errorOf(response.body).code).toBe('COUPON_UNAVAILABLE');
    },
  );

  it('AC-3-10 two concurrent orders with the same coupon: exactly one 201 and one 409', async () => {
    await seedAll();
    const responses = await Promise.all([
      post({ couponCode: 'ALL10' }),
      post({ couponCode: 'ALL10' }),
    ]);
    expect(responses.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await countRows(t.pool, 'orders')).toBe(1);
    // The losing order's stock reservation was rolled back.
    expect(await stockOf(t.pool, 'chair')).toBe(99);
  });

  it('AC-3-11 more than one coupon code is rejected with 422', async () => {
    await seedAll();
    expect((await post({ couponCode: ['ALL10', 'FURN10'] })).status).toBe(422);
    expect((await post({ couponCodes: ['ALL10', 'FURN10'] })).status).toBe(422);
  });

  it('AC-3-12 without a coupon every line discount is 0', async () => {
    await seedAll();
    const order: OrderDetailsDto = await t.createOrder({
      email: 'c@example.com',
      items: mixedItems,
    });
    expect(order.lines.every((l) => l.discountMinor === 0)).toBe(true);
    expect(order.coupon).toBeNull();
  });
});
