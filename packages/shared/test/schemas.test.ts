import { describe, expect, it } from 'vitest';
import {
  createOrderRequestSchema,
  listOrdersQuerySchema,
  MAX_QUANTITY_PER_LINE,
  paymentRequestSchema,
  refundRequestSchema,
} from '../src/index';

const valid = {
  email: 'anna@example.com',
  items: [{ productId: 'p1', quantity: 1 }],
};

describe('createOrderRequestSchema', () => {
  it('accepts a valid request and defaults the coupon, country and currency to null', () => {
    expect(createOrderRequestSchema.parse(valid)).toEqual({
      ...valid,
      couponCode: null,
      deliveryCountry: null,
      currency: null,
    });
  });

  it('A1 A2 accepts a chosen delivery country and currency', () => {
    const parsed = createOrderRequestSchema.parse({
      ...valid,
      deliveryCountry: 'IE',
      currency: 'EUR',
    });
    expect([parsed.deliveryCountry, parsed.currency]).toEqual(['IE', 'EUR']);
  });

  it.each([{ deliveryCountry: 'FR' }, { currency: 'USD' }, { deliveryCountry: 'gb' }])(
    'BR-4 rejects %j',
    (choice) => {
      expect(createOrderRequestSchema.safeParse({ ...valid, ...choice }).success).toBe(false);
    },
  );

  it('AC-1-3 rejects an order without lines', () => {
    expect(createOrderRequestSchema.safeParse({ ...valid, items: [] }).success).toBe(false);
  });

  it.each([0, -1, 1.5, '2', null, MAX_QUANTITY_PER_LINE + 1])(
    'AC-1-4 rejects quantity %s',
    (quantity) => {
      const result = createOrderRequestSchema.safeParse({
        ...valid,
        items: [{ productId: 'p1', quantity }],
      });
      expect(result.success).toBe(false);
    },
  );

  it('AC-1-6 rejects the same product in two lines', () => {
    const result = createOrderRequestSchema.safeParse({
      ...valid,
      items: [
        { productId: 'p1', quantity: 1 },
        { productId: 'p1', quantity: 2 },
      ],
    });
    expect(result.success).toBe(false);
    expect(JSON.stringify(result.error?.issues)).toContain('Duplicate product');
  });

  it.each([undefined, '', '   ', 'not-an-email', 42])('AC-2-2 rejects email %s', (email) => {
    expect(createOrderRequestSchema.safeParse({ ...valid, email }).success).toBe(false);
  });

  it('AC-2-3 trims and lower-cases the email and trims the coupon code', () => {
    const parsed = createOrderRequestSchema.parse({
      ...valid,
      email: ' Anna@Example.com ',
      couponCode: ' welcome10 ',
    });
    expect(parsed.email).toBe('anna@example.com');
    expect(parsed.couponCode).toBe('welcome10');
  });

  it.each(['', '   ', null])('treats coupon code %j as no coupon', (couponCode) => {
    expect(createOrderRequestSchema.parse({ ...valid, couponCode }).couponCode).toBeNull();
  });

  it('AC-3-11 rejects more than one coupon code', () => {
    expect(createOrderRequestSchema.safeParse({ ...valid, couponCode: ['A', 'B'] }).success).toBe(
      false,
    );
    expect(createOrderRequestSchema.safeParse({ ...valid, couponCodes: ['A', 'B'] }).success).toBe(
      false,
    );
  });
});

describe('paymentRequestSchema', () => {
  it.each(['success', 'failure'])('accepts outcome %s', (outcome) => {
    expect(paymentRequestSchema.parse({ outcome })).toEqual({ outcome });
  });

  it.each([undefined, 'failed', 'ok'])('rejects outcome %s', (outcome) => {
    expect(paymentRequestSchema.safeParse({ outcome }).success).toBe(false);
  });
});

describe('refundRequestSchema', () => {
  it('accepts an empty body', () => {
    expect(refundRequestSchema.parse({})).toEqual({});
  });

  it('AC-13-8 rejects a refund amount', () => {
    expect(refundRequestSchema.safeParse({ amountMinor: 100 }).success).toBe(false);
  });
});

describe('listOrdersQuerySchema', () => {
  it.each([{}, { email: '' }, { email: '  ' }, { email: ['a@b.co', 'c@d.co'] }])(
    'AC-14-9 rejects %j',
    (query) => {
      expect(listOrdersQuerySchema.safeParse(query).success).toBe(false);
    },
  );

  it('normalises the email', () => {
    expect(listOrdersQuerySchema.parse({ email: ' Anna@Example.com ' })).toEqual({
      email: 'anna@example.com',
    });
  });
});
