import { customerFixture, productFixture } from '@fena/db/test-support';
import type { ApiErrorBody, OrderDetailsDto, QuoteDto } from '@fena/shared';
import supertest from 'supertest';
import { describe, expect, it } from 'vitest';
import {
  appWith,
  countRows,
  couponStateOf,
  stockOf,
  UNKNOWN_ORDER_ID,
  useTestApi,
} from './helpers';

const t = useTestApi();

// The illustrative example of requirements section 7.1.
const gbCustomer = customerFixture({
  id: 'gb',
  email: 'gb@example.com',
  discountCoupons: [
    { code: 'FURN15', expired: false, discountPercentage: 15, category: 'furniture' },
  ],
});
const exampleProducts = [
  productFixture({
    id: 'oak-desk',
    name: 'Oak desk',
    category: 'furniture',
    priceList: { gbpMinor: 12995 },
  }),
  productFixture({
    id: 'usb-c-hub',
    name: 'USB-C hub',
    category: 'electronics',
    priceList: { gbpMinor: 2499 },
  }),
  productFixture({
    id: 'gift-wrap',
    name: 'Gift wrap',
    category: null,
    priceList: { gbpMinor: 850 },
  }),
];
const exampleOrder = {
  email: 'gb@example.com',
  couponCode: 'FURN15',
  items: [
    { productId: 'oak-desk', quantity: 2 },
    { productId: 'usb-c-hub', quantity: 2 },
    { productId: 'gift-wrap', quantity: 1 },
  ],
};

function collectNumbers(value: unknown, out: number[] = []): number[] {
  if (typeof value === 'number') out.push(value);
  else if (Array.isArray(value)) value.forEach((v) => collectNumbers(v, out));
  else if (value !== null && typeof value === 'object') {
    Object.values(value).forEach((v) => collectNumbers(v, out));
  }
  return out;
}

describe('pricing through the API (BR-5)', () => {
  it('AC-5-1 a GB order with the 7.1 lines and coupon matches the 7.1 table exactly', async () => {
    await t.seed({ customers: [gbCustomer], products: exampleProducts });
    const order = await t.createOrder(exampleOrder);
    expect(
      order.lines.map((l) => [
        l.subtotalMinor,
        l.discountMinor,
        l.taxableMinor,
        l.vatMinor,
        l.totalMinor,
      ]),
    ).toEqual([
      [25990, 3899, 22091, 4418, 26509],
      [4998, 0, 4998, 1000, 5998],
      [850, 0, 850, 170, 1020],
    ]);
    expect(order.totals).toEqual({
      subtotalMinor: 31838,
      discountTotalMinor: 3899,
      taxableTotalMinor: 27939,
      vatTotalMinor: 5588,
      totalMinor: 33527,
    });
  });

  it('AC-5-2 an IE line with taxable 1050 has VAT 242', async () => {
    await t.seed({
      customers: [
        customerFixture({ email: 'ie@example.com', deliveryCountry: 'IE', orderCurrency: 'EUR' }),
      ],
      products: [productFixture({ id: 'p', priceList: { eurMinor: 1050 } })],
    });
    const order = await t.createOrder({
      email: 'ie@example.com',
      items: [{ productId: 'p', quantity: 1 }],
    });
    expect(order.lines[0]?.vatMinor).toBe(242);
  });

  it('AC-5-3 three GB lines with taxable 3 each have vat_total 3, not 2', async () => {
    await t.seed({
      customers: [gbCustomer],
      products: ['a', 'b', 'c'].map((id) => productFixture({ id, priceList: { gbpMinor: 3 } })),
    });
    const order = await t.createOrder({
      email: 'gb@example.com',
      items: ['a', 'b', 'c'].map((productId) => ({ productId, quantity: 1 })),
    });
    expect(order.totals.vatTotalMinor).toBe(3);
  });

  it('AC-5-4 a GB customer paying in EUR gets eurMinor prices and GB VAT', async () => {
    await t.seed({
      customers: [
        customerFixture({
          email: 'gbeur@example.com',
          deliveryCountry: 'GB',
          orderCurrency: 'EUR',
        }),
      ],
      products: [productFixture({ id: 'p', priceList: { gbpMinor: 1000, eurMinor: 1150 } })],
    });
    const order = await t.createOrder({
      email: 'gbeur@example.com',
      items: [{ productId: 'p', quantity: 1 }],
    });
    expect([order.currency, order.lines[0]?.unitPriceMinor, order.vatRateBp]).toEqual([
      'EUR',
      1150,
      2000,
    ]);
  });

  it('AC-5-5 an existing order keeps its VAT rate when the configured rate changes; new orders use the new rate', async () => {
    await t.seed({ customers: [gbCustomer], products: exampleProducts });
    const before = await t.createOrder(exampleOrder);
    const restarted = appWith(t.pool, t.clock, { vatRatesBp: { GB: 2100, IE: 2300 } }).app;
    const newOrder = await supertest(restarted)
      .post('/api/orders')
      .send({ email: 'gb@example.com', items: [{ productId: 'gift-wrap', quantity: 1 }] });
    expect((newOrder.body as { order: OrderDetailsDto }).order.vatRateBp).toBe(2100);
    const reread = await supertest(restarted).get(`/api/orders/${before.id}`);
    const old = (reread.body as { order: OrderDetailsDto }).order;
    expect(old.vatRateBp).toBe(2000);
    expect(old.totals).toEqual(before.totals);
  });

  it('AC-5-6 every amount in the response is an integer', async () => {
    await t.seed({ customers: [gbCustomer], products: exampleProducts });
    const order = await t.createOrder(exampleOrder);
    const { lines, totals } = order;
    expect(collectNumbers({ lines, totals }).every(Number.isInteger)).toBe(true);
  });
});

describe('delivery country and currency chosen by the customer (BR-4, BR-5, A1, A2)', () => {
  const both = productFixture({ id: 'both', priceList: { gbpMinor: 1000, eurMinor: 1200 } });

  it('the chosen delivery country sets the VAT rate; the profile is only the default', async () => {
    await t.seed({ customers: [gbCustomer], products: [both] });
    const items = [{ productId: 'both', quantity: 1 }];
    const byProfile = await t.createOrder({ email: 'gb@example.com', items });
    const toIreland = await t.createOrder({
      email: 'gb@example.com',
      items,
      deliveryCountry: 'IE',
    });
    expect([byProfile.deliveryCountry, byProfile.vatRateBp, byProfile.totals.totalMinor]).toEqual([
      'GB',
      2000,
      1200,
    ]);
    expect([toIreland.deliveryCountry, toIreland.vatRateBp, toIreland.totals.totalMinor]).toEqual([
      'IE',
      2300,
      1230,
    ]);
  });

  it('the chosen currency sets the prices; a product without that price is 422', async () => {
    await t.seed({
      customers: [gbCustomer],
      products: [both, productFixture({ id: 'gbp-only', priceList: { gbpMinor: 500 } })],
    });
    const order = await t.createOrder({
      email: 'gb@example.com',
      currency: 'EUR',
      items: [{ productId: 'both', quantity: 1 }],
    });
    expect([order.currency, order.lines[0]?.unitPriceMinor]).toEqual(['EUR', 1200]);
    const response = await t
      .http()
      .post('/api/orders')
      .send({
        email: 'gb@example.com',
        currency: 'EUR',
        items: [{ productId: 'gbp-only', quantity: 1 }],
      });
    expect(response.status).toBe(422);
    expect((response.body as ApiErrorBody).error.code).toBe('PRICE_NOT_AVAILABLE');
  });

  it.each([{ deliveryCountry: 'FR' }, { currency: 'USD' }])(
    'AC-4-3 a delivery country or currency outside GB/IE and GBP/EUR is 422 (%j)',
    async (choice) => {
      await t.seed({ customers: [gbCustomer], products: [both] });
      const response = await t
        .http()
        .post('/api/orders')
        .send({ email: 'gb@example.com', items: [{ productId: 'both', quantity: 1 }], ...choice });
      expect(response.status).toBe(422);
      expect(await countRows(t.pool, 'orders')).toBe(0);
    },
  );

  it('the quote uses the same choice as order creation', async () => {
    await t.seed({ customers: [gbCustomer], products: [both] });
    const response = await t
      .http()
      .post('/api/orders/quote')
      .send({
        email: 'gb@example.com',
        deliveryCountry: 'IE',
        currency: 'EUR',
        items: [{ productId: 'both', quantity: 1 }],
      });
    const { quote } = response.body as { quote: QuoteDto };
    expect([
      quote.deliveryCountry,
      quote.currency,
      quote.vatRateBp,
      quote.totals.totalMinor,
    ]).toEqual(['IE', 'EUR', 2300, 1476]);
  });
});

describe('order details (BR-6)', () => {
  it('AC-6-1 shows every line and order field', async () => {
    await t.seed({ customers: [gbCustomer], products: exampleProducts });
    const created = await t.createOrder(exampleOrder);
    const response = await t.http().get(`/api/orders/${created.id}`);
    expect(response.status).toBe(200);
    const order = (response.body as { order: OrderDetailsDto }).order;
    expect(order.lines[0]).toEqual({
      productId: 'oak-desk',
      productName: 'Oak desk',
      category: 'furniture',
      unitPriceMinor: 12995,
      quantity: 2,
      subtotalMinor: 25990,
      discountMinor: 3899,
      taxableMinor: 22091,
      vatMinor: 4418,
      totalMinor: 26509,
    });
    expect(order).toMatchObject({
      currency: 'GBP',
      coupon: { code: 'FURN15', discountPercentage: 15, category: 'furniture' },
      vatRateBp: 2000,
      totals: {
        subtotalMinor: 31838,
        discountTotalMinor: 3899,
        vatTotalMinor: 5588,
        totalMinor: 33527,
      },
      paymentStatus: 'pending',
      orderStatus: 'awaiting_payment',
      createdAt: created.createdAt,
      expiresAt: created.expiresAt,
    });
  });

  it('AC-6-2 the order totals equal the sums of the line values', async () => {
    await t.seed({ customers: [gbCustomer], products: exampleProducts });
    const order = await t.createOrder(exampleOrder);
    const sum = (pick: (l: OrderDetailsDto['lines'][number]) => number) =>
      order.lines.reduce((acc, l) => acc + pick(l), 0);
    expect(order.totals).toEqual({
      subtotalMinor: sum((l) => l.subtotalMinor),
      discountTotalMinor: sum((l) => l.discountMinor),
      taxableTotalMinor: sum((l) => l.taxableMinor),
      vatTotalMinor: sum((l) => l.vatMinor),
      totalMinor: sum((l) => l.totalMinor),
    });
  });

  it('AC-6-3 a later price change does not change an existing order', async () => {
    await t.seed({ customers: [gbCustomer], products: exampleProducts });
    const created = await t.createOrder(exampleOrder);
    await t.pool.query(`UPDATE products SET price_gbp_minor = 99999 WHERE id = 'oak-desk'`);
    const response = await t.http().get(`/api/orders/${created.id}`);
    const order = (response.body as { order: OrderDetailsDto }).order;
    expect(order.lines[0]?.unitPriceMinor).toBe(12995);
    expect(order.totals).toEqual(created.totals);
  });

  it.each([UNKNOWN_ORDER_ID, 'not-a-uuid'])(
    'AC-6-4 an unknown order id (%s) is 404',
    async (id) => {
      const response = await t.http().get(`/api/orders/${id}`);
      expect(response.status).toBe(404);
      expect((response.body as ApiErrorBody).error.code).toBe('ORDER_NOT_FOUND');
    },
  );
});

describe('POST /api/orders/quote (OQ-5)', () => {
  it('prices like order creation and reserves nothing', async () => {
    await t.seed({ customers: [gbCustomer], products: exampleProducts });
    const response = await t.http().post('/api/orders/quote').send(exampleOrder);
    expect(response.status).toBe(200);
    const quote = (response.body as { quote: QuoteDto }).quote;
    expect(quote.totals.totalMinor).toBe(33527);
    expect(quote).toMatchObject({ currency: 'GBP', deliveryCountry: 'GB', vatRateBp: 2000 });
    expect(await countRows(t.pool, 'orders')).toBe(0);
    expect(await stockOf(t.pool, 'oak-desk')).toBe(100);
    expect(await couponStateOf(t.pool, 'gb', 'FURN15')).toBe('available');
  });

  it('returns the same errors as order creation', async () => {
    await t.seed({ customers: [gbCustomer], products: exampleProducts });
    const response = await t
      .http()
      .post('/api/orders/quote')
      .send({ ...exampleOrder, items: [{ productId: 'gift-wrap', quantity: 1 }] });
    expect(response.status).toBe(422);
    expect((response.body as ApiErrorBody).error.code).toBe('COUPON_NOT_APPLICABLE');
  });
});
