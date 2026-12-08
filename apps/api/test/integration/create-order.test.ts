import { customerFixture, productFixture } from '@fena/db/test-support';
import type { ApiErrorBody, OrderDetailsDto, ProductDto } from '@fena/shared';
import supertest from 'supertest';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config';
import {
  appWith,
  countRows,
  couponStateOf,
  START,
  stockOf,
  TTL_SECONDS,
  useTestApi,
} from './helpers';

const t = useTestApi();

const anna = customerFixture({
  id: 'anna',
  email: 'anna@example.com',
  discountCoupons: [{ code: 'WELCOME10', expired: false, discountPercentage: 10, category: null }],
});
const p1 = productFixture({ id: 'p1', inStock: 10 });
const p2 = productFixture({ id: 'p2', inStock: 10 });

function errorOf(body: unknown) {
  return (body as ApiErrorBody).error;
}

describe('GET /api/products (BR-1)', () => {
  it('AC-1-1 lists every product with availability and ex-VAT prices; a missing currency is null', async () => {
    await t.seed({
      products: [
        productFixture({
          id: 'desk',
          name: 'Desk',
          shortDescription: 'Oak',
          category: 'furniture',
          inStock: 3,
          allowSellingWhenOutOfStock: false,
          priceList: { gbpMinor: 12995, eurMinor: 14995 },
        }),
        productFixture({
          id: 'plug',
          name: 'Plug',
          category: 'electronics',
          inStock: 0,
          allowSellingWhenOutOfStock: true,
          priceList: { gbpMinor: 1299 },
        }),
      ],
    });
    const response = await t.http().get('/api/products');
    expect(response.status).toBe(200);
    expect((response.body as { vatRatesBp: unknown }).vatRatesBp).toEqual({ GB: 2000, IE: 2300 });
    expect((response.body as { products: ProductDto[] }).products).toEqual([
      {
        id: 'desk',
        name: 'Desk',
        shortDescription: 'Oak',
        category: 'furniture',
        inStock: 3,
        allowSellingWhenOutOfStock: false,
        priceList: { gbpMinor: 12995, eurMinor: 14995 },
      },
      {
        id: 'plug',
        name: 'Plug',
        shortDescription: 'Test product',
        category: 'electronics',
        inStock: 0,
        allowSellingWhenOutOfStock: true,
        priceList: { gbpMinor: 1299, eurMinor: null },
      },
    ]);
  });
});

describe('POST /api/orders (BR-1, BR-2, BR-4)', () => {
  it('AC-1-2 creates an order with the requested lines, pending, expiring after the TTL', async () => {
    await t.seed({ customers: [anna], products: [p1, p2] });
    const response = await t
      .http()
      .post('/api/orders')
      .send({
        email: 'anna@example.com',
        items: [
          { productId: 'p1', quantity: 1 },
          { productId: 'p2', quantity: 3 },
        ],
      });
    expect(response.status).toBe(201);
    const order = (response.body as { order: OrderDetailsDto }).order;
    expect(response.headers.location).toBe(`/api/orders/${order.id}`);
    expect(order.lines.map((l) => [l.productId, l.quantity])).toEqual([
      ['p1', 1],
      ['p2', 3],
    ]);
    expect(order.paymentStatus).toBe('pending');
    expect(order.orderStatus).toBe('awaiting_payment');
    expect(order.createdAt).toBe(START);
    expect(Date.parse(order.expiresAt) - Date.parse(order.createdAt)).toBe(TTL_SECONDS * 1000);
  });

  it('AC-1-2 writes an ORDER_CREATED outbox event carrying expiresAt in the same transaction', async () => {
    await t.seed({ customers: [anna], products: [p1] });
    const order = await t.createOrder({
      email: 'anna@example.com',
      items: [{ productId: 'p1', quantity: 1 }],
    });
    const events = await t.pool.query<{ type: string; aggregateId: string; payload: unknown }>(
      'SELECT type, aggregate_id AS "aggregateId", payload FROM outbox_events',
    );
    expect(events.rows).toEqual([
      {
        type: 'ORDER_CREATED',
        aggregateId: order.id,
        payload: { orderId: order.id, expiresAt: order.expiresAt },
      },
    ]);
  });

  it('AC-1-3 rejects an order without lines with 422', async () => {
    await t.seed({ customers: [anna] });
    const response = await t
      .http()
      .post('/api/orders')
      .send({ email: 'anna@example.com', items: [] });
    expect(response.status).toBe(422);
    expect(errorOf(response.body).code).toBe('VALIDATION_FAILED');
    expect(await countRows(t.pool, 'orders')).toBe(0);
  });

  it.each([0, -1, 1.5])('AC-1-4 rejects quantity %s with 422', async (quantity) => {
    await t.seed({ customers: [anna], products: [p1] });
    const response = await t
      .http()
      .post('/api/orders')
      .send({ email: 'anna@example.com', items: [{ productId: 'p1', quantity }] });
    expect(response.status).toBe(422);
    expect(await countRows(t.pool, 'orders')).toBe(0);
  });

  it('AC-1-5 rejects an unknown product id with 422 and lists it', async () => {
    await t.seed({ customers: [anna], products: [p1] });
    const response = await t
      .http()
      .post('/api/orders')
      .send({
        email: 'anna@example.com',
        items: [
          { productId: 'p1', quantity: 1 },
          { productId: 'nope', quantity: 1 },
        ],
      });
    expect(response.status).toBe(422);
    expect(errorOf(response.body)).toMatchObject({
      code: 'PRODUCT_NOT_FOUND',
      details: { productIds: ['nope'] },
    });
    expect(await countRows(t.pool, 'orders')).toBe(0);
    expect(await stockOf(t.pool, 'p1')).toBe(10);
  });

  it('AC-1-6 rejects a duplicate product line with 422 and reserves nothing', async () => {
    await t.seed({ customers: [anna], products: [p1] });
    const response = await t
      .http()
      .post('/api/orders')
      .send({
        email: 'anna@example.com',
        couponCode: 'WELCOME10',
        items: [
          { productId: 'p1', quantity: 1 },
          { productId: 'p1', quantity: 2 },
        ],
      });
    expect(response.status).toBe(422);
    expect(await countRows(t.pool, 'orders')).toBe(0);
    expect(await stockOf(t.pool, 'p1')).toBe(10);
    expect(await couponStateOf(t.pool, 'anna', 'WELCOME10')).toBe('available');
  });

  it('AC-1-7 rejects with 409 when one line lacks stock, and changes no stock (all-or-nothing)', async () => {
    await t.seed({
      customers: [anna],
      products: [
        productFixture({ id: 'p', inStock: 2, allowSellingWhenOutOfStock: false }),
        productFixture({ id: 'q', inStock: 5 }),
      ],
    });
    const response = await t
      .http()
      .post('/api/orders')
      .send({
        email: 'anna@example.com',
        items: [
          { productId: 'q', quantity: 1 },
          { productId: 'p', quantity: 3 },
        ],
      });
    expect(response.status).toBe(409);
    expect(errorOf(response.body)).toMatchObject({
      code: 'INSUFFICIENT_STOCK',
      details: { productId: 'p' },
    });
    expect(await stockOf(t.pool, 'p')).toBe(2);
    expect(await stockOf(t.pool, 'q')).toBe(5);
    expect(await countRows(t.pool, 'orders')).toBe(0);
    expect(await countRows(t.pool, 'outbox_events')).toBe(0);
  });

  it('AC-1-8 sells the last units: stock goes to 0', async () => {
    await t.seed({ customers: [anna], products: [productFixture({ id: 'p', inStock: 2 })] });
    await t.createOrder({ email: 'anna@example.com', items: [{ productId: 'p', quantity: 2 }] });
    expect(await stockOf(t.pool, 'p')).toBe(0);
  });

  it('AC-1-9 oversells when allowSellingWhenOutOfStock: stock goes negative', async () => {
    await t.seed({
      customers: [anna],
      products: [productFixture({ id: 'p', inStock: 1, allowSellingWhenOutOfStock: true })],
    });
    await t.createOrder({ email: 'anna@example.com', items: [{ productId: 'p', quantity: 3 }] });
    expect(await stockOf(t.pool, 'p')).toBe(-2);
  });

  it('AC-1-10 two concurrent orders for the last unit: exactly one 201 and one 409', async () => {
    for (let round = 0; round < 5; round += 1) {
      const id = `last-${round}`;
      await t.seed({
        customers: round === 0 ? [anna] : [],
        products: [productFixture({ id, inStock: 1, allowSellingWhenOutOfStock: false })],
      });
      const body = { email: 'anna@example.com', items: [{ productId: id, quantity: 1 }] };
      const responses = await Promise.all([
        t.http().post('/api/orders').send(body),
        t.http().post('/api/orders').send(body),
      ]);
      expect(responses.map((r) => r.status).sort()).toEqual([201, 409]);
      expect(await stockOf(t.pool, id)).toBe(0);
    }
  });

  it('AC-1-11 rejects a product without a price in the customer currency with 422, reserving nothing', async () => {
    const eurCustomer = customerFixture({
      id: 'eur',
      email: 'eur@example.com',
      deliveryCountry: 'IE',
      orderCurrency: 'EUR',
      discountCoupons: [{ code: 'ALL5', expired: false, discountPercentage: 5, category: null }],
    });
    await t.seed({
      customers: [eurCustomer],
      products: [productFixture({ id: 'gbp-only', inStock: 4, priceList: { gbpMinor: 100 } })],
    });
    const response = await t
      .http()
      .post('/api/orders')
      .send({
        email: 'eur@example.com',
        couponCode: 'ALL5',
        items: [{ productId: 'gbp-only', quantity: 1 }],
      });
    expect(response.status).toBe(422);
    expect(errorOf(response.body)).toMatchObject({
      code: 'PRICE_NOT_AVAILABLE',
      details: { productId: 'gbp-only', currency: 'EUR' },
    });
    expect(await stockOf(t.pool, 'gbp-only')).toBe(4);
    expect(await couponStateOf(t.pool, 'eur', 'ALL5')).toBe('available');
  });

  it('AC-2-1 rejects an unknown email with 404; stock and coupons unchanged', async () => {
    await t.seed({ customers: [anna], products: [p1] });
    const response = await t
      .http()
      .post('/api/orders')
      .send({
        email: 'nobody@example.com',
        couponCode: 'WELCOME10',
        items: [{ productId: 'p1', quantity: 1 }],
      });
    expect(response.status).toBe(404);
    expect(errorOf(response.body).code).toBe('CUSTOMER_NOT_FOUND');
    expect(await countRows(t.pool, 'orders')).toBe(0);
    expect(await stockOf(t.pool, 'p1')).toBe(10);
    expect(await couponStateOf(t.pool, 'anna', 'WELCOME10')).toBe('available');
  });

  it.each([{}, { email: '' }, { email: 'not-an-email' }])(
    'AC-2-2 rejects a missing, empty or invalid email with 422 (%j)',
    async (emailPart) => {
      await t.seed({ customers: [anna], products: [p1] });
      const response = await t
        .http()
        .post('/api/orders')
        .send({ ...emailPart, items: [{ productId: 'p1', quantity: 1 }] });
      expect(response.status).toBe(422);
      expect(await countRows(t.pool, 'orders')).toBe(0);
    },
  );

  it('AC-2-3 matches the email and the coupon code after trimming, without regard to case', async () => {
    await t.seed({ customers: [anna], products: [p1] });
    const order = await t.createOrder({
      email: ' Anna@Example.com ',
      couponCode: ' welcome10 ',
      items: [{ productId: 'p1', quantity: 1 }],
    });
    expect(order.customer.id).toBe('anna');
    expect(order.coupon?.code).toBe('WELCOME10');
  });

  it("AC-2-4 links the order to the customer and takes the customer's currency and country", async () => {
    await t.seed({
      customers: [
        customerFixture({
          id: 'ciaran',
          email: 'ciaran@example.com',
          deliveryCountry: 'IE',
          orderCurrency: 'EUR',
        }),
      ],
      products: [p1],
    });
    const order = await t.createOrder({
      email: 'ciaran@example.com',
      items: [{ productId: 'p1', quantity: 1 }],
    });
    expect(order.customer).toEqual({
      id: 'ciaran',
      name: expect.any(String) as unknown,
      email: 'ciaran@example.com',
    });
    expect(order.currency).toBe('EUR');
    expect(order.deliveryCountry).toBe('IE');
  });

  it('AC-4-1 a GB customer gets delivery country GB and VAT 2000 bp', async () => {
    await t.seed({ customers: [anna], products: [p1] });
    const order = await t.createOrder({
      email: 'anna@example.com',
      items: [{ productId: 'p1', quantity: 1 }],
    });
    expect([order.deliveryCountry, order.vatRateBp]).toEqual(['GB', 2000]);
  });

  it('AC-4-2 an IE customer gets delivery country IE and VAT 2300 bp', async () => {
    await t.seed({
      customers: [
        customerFixture({ email: 'ie@example.com', deliveryCountry: 'IE', orderCurrency: 'EUR' }),
      ],
      products: [p1],
    });
    const order = await t.createOrder({
      email: 'ie@example.com',
      items: [{ productId: 'p1', quantity: 1 }],
    });
    expect([order.deliveryCountry, order.vatRateBp]).toEqual(['IE', 2300]);
  });

  it('AC-4-3 rejects a customer whose delivery country is neither GB nor IE with 422', async () => {
    await t.seed({ products: [p1] });
    // Test fixture only: §6.1 data cannot contain it, so it is inserted directly.
    await t.pool.query(
      `INSERT INTO customers (id, name, email, delivery_country, order_currency)
       VALUES ('fr', 'Fr', 'fr@example.com', 'FR', 'EUR')`,
    );
    const response = await t
      .http()
      .post('/api/orders')
      .send({ email: 'fr@example.com', items: [{ productId: 'p1', quantity: 1 }] });
    expect(response.status).toBe(422);
    expect(errorOf(response.body).code).toBe('UNSUPPORTED_DELIVERY_COUNTRY');
    expect(await countRows(t.pool, 'orders')).toBe(0);
  });

  it('AC-8-1 without ORDER_PAYMENT_TTL_SECONDS an order expires 600 s after creation', async () => {
    const config = loadConfig({ DATABASE_URL: 'postgres://localhost/fena' });
    const { app } = appWith(t.pool, t.clock, config);
    await t.seed({ customers: [anna], products: [p1] });
    const response = await supertest(app)
      .post('/api/orders')
      .send({ email: 'anna@example.com', items: [{ productId: 'p1', quantity: 1 }] });
    const order = (response.body as { order: OrderDetailsDto }).order;
    expect(Date.parse(order.expiresAt) - Date.parse(order.createdAt)).toBe(600_000);
  });

  it('AC-8-2 with ORDER_PAYMENT_TTL_SECONDS = 30 an order expires 30 s after creation', async () => {
    const config = loadConfig({
      DATABASE_URL: 'postgres://localhost/fena',
      ORDER_PAYMENT_TTL_SECONDS: '30',
    });
    const { app } = appWith(t.pool, t.clock, config);
    await t.seed({ customers: [anna], products: [p1] });
    const response = await supertest(app)
      .post('/api/orders')
      .send({ email: 'anna@example.com', items: [{ productId: 'p1', quantity: 1 }] });
    const order = (response.body as { order: OrderDetailsDto }).order;
    expect(Date.parse(order.expiresAt) - Date.parse(order.createdAt)).toBe(30_000);
  });
});
