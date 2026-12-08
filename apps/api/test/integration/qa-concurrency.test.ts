// QA regression tests added by the qa-engineer (docs/qa-report.md). They pass on the current code
// and guard the lock order and the race rules that the live checks exercised with parallel curl.
import { expireOrder } from '@fena/db';
import { customerFixture, productFixture } from '@fena/db/test-support';
import type { OrderDetailsDto, PaymentResultDto } from '@fena/shared';
import { describe, expect, it } from 'vitest';
import { countersOf, countRows, statusesOf, stockOf, TTL_SECONDS, useTestApi } from './helpers';

const t = useTestApi();

const PRODUCT_IDS = ['qa-a', 'qa-b', 'qa-c'];

const customers = [0, 1, 2, 3].map((n) =>
  customerFixture({
    id: `qa-c${n}`,
    email: `qa-c${n}@example.com`,
    discountCoupons: [{ code: 'ALL10', expired: false, discountPercentage: 10, category: null }],
  }),
);

function body(customer: number, productIds: readonly string[], couponCode?: string) {
  return {
    email: `qa-c${customer}@example.com`,
    items: productIds.map((productId) => ({ productId, quantity: 1 })),
    ...(couponCode === undefined ? {} : { couponCode }),
  };
}

describe('QA: concurrency regressions (NFR-10, ADR-005)', () => {
  it('NFR-10 concurrent multi-line orders with lines in opposite order, racing expiries, never deadlock', async () => {
    await t.seed({
      customers,
      products: PRODUCT_IDS.map((id) => productFixture({ id, inStock: 1000 })),
    });
    const forward = PRODUCT_IDS;
    const backward = [...PRODUCT_IDS].reverse();

    for (let round = 0; round < 4; round += 1) {
      // Orders from the previous round become overdue and expire while new orders are created:
      // expiry locks orders -> coupons -> products, creation locks coupons -> products.
      const overdue = await t.pool.query<{ id: string }>(
        `SELECT id FROM orders WHERE payment_status = 'pending'`,
      );
      t.clock.advanceSeconds(TTL_SECONDS);
      const creations = [0, 1, 2, 3].flatMap((customer) => [
        t
          .http()
          .post('/api/orders')
          .send(body(customer, customer % 2 === 0 ? forward : backward, 'ALL10')),
        t
          .http()
          .post('/api/orders')
          .send(body(customer, customer % 2 === 0 ? backward : forward)),
      ]);
      const expiries = overdue.rows.map(({ id }) => expireOrder(t.pool, id, t.clock.read));
      const [responses] = await Promise.all([Promise.all(creations), Promise.all(expiries)]);

      // 201 or a business 409 (the coupon is still reserved by an order of this round); never 500.
      for (const response of responses) {
        expect([201, 409], JSON.stringify(response.body)).toContain(response.status);
      }
    }

    // Stock moved exactly by the lines of the orders that are still pending.
    const pendingLines = await countRows(
      t.pool,
      'order_items i JOIN orders o ON o.id = i.order_id',
      `o.payment_status = 'pending' AND i.product_id = $1`,
      ['qa-a'],
    );
    for (const id of PRODUCT_IDS) {
      expect(await stockOf(t.pool, id)).toBe(1000 - pendingLines);
    }
  });

  it('A10 A11 success and failure attempts racing on one pending order: one success, nothing recorded after it', async () => {
    await t.seed({ customers, products: [productFixture({ id: 'qa-a', inStock: 10 })] });
    const order = await t.createOrder(body(0, ['qa-a'], 'ALL10'));

    const attempts = Array.from({ length: 12 }, (_, i) =>
      t
        .http()
        .post(`/api/orders/${order.id}/payments`)
        .send({ outcome: i % 3 === 0 ? 'success' : 'failure' }),
    );
    const responses = await Promise.all(attempts);

    const accepted = responses.filter((r) => r.status === 200);
    const successes = accepted.filter(
      (r) => (r.body as PaymentResultDto).attempt.outcome === 'success',
    );
    expect(successes).toHaveLength(1);
    expect(responses.every((r) => r.status === 200 || r.status === 409)).toBe(true);
    // Every accepted attempt is recorded, the success is the last one, rejected ones are not (R5).
    const details = (await t.http().get(`/api/orders/${order.id}`)).body as {
      order: OrderDetailsDto;
    };
    const history = details.order.paymentAttempts.map((a) => a.outcome);
    expect(history).toHaveLength(accepted.length);
    expect(history.at(-1)).toBe('success');
    expect(history.filter((o) => o === 'success')).toHaveLength(1);
    expect(await statusesOf(t.pool, order.id)).toEqual({ payment: 'paid', order: 'confirmed' });
    expect(await countersOf(t.pool, 'qa-c0')).toEqual({ completed: 1, abandoned: 0 });
    expect(await countRows(t.pool, 'notifications', 'order_id = $1', [order.id])).toBe(1);
  });
});
