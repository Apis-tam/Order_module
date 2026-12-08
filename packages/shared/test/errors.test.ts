import { describe, expect, it } from 'vitest';
import { DomainError, ERROR_CATALOGUE, toErrorBody } from '../src/index';

describe('error catalogue (OQ-1)', () => {
  it('maps the HTTP statuses of requirements section 9', () => {
    const statusOf = (code: keyof typeof ERROR_CATALOGUE) => ERROR_CATALOGUE[code].httpStatus;
    expect(statusOf('CUSTOMER_NOT_FOUND')).toBe(404);
    expect(statusOf('ORDER_NOT_FOUND')).toBe(404);
    expect(statusOf('VALIDATION_FAILED')).toBe(422);
    expect(statusOf('PRODUCT_NOT_FOUND')).toBe(422);
    expect(statusOf('PRICE_NOT_AVAILABLE')).toBe(422);
    expect(statusOf('UNSUPPORTED_DELIVERY_COUNTRY')).toBe(422);
    expect(statusOf('COUPON_INVALID')).toBe(422);
    expect(statusOf('COUPON_EXPIRED')).toBe(422);
    expect(statusOf('COUPON_NOT_APPLICABLE')).toBe(422);
    expect(statusOf('COUPON_UNAVAILABLE')).toBe(409);
    expect(statusOf('INSUFFICIENT_STOCK')).toBe(409);
    expect(statusOf('PAYMENT_WINDOW_CLOSED')).toBe(409);
    expect(statusOf('ACTION_NOT_ALLOWED')).toBe(409);
  });

  it('gives every code a human-readable default message', () => {
    for (const entry of Object.values(ERROR_CATALOGUE)) {
      expect(entry.message.length).toBeGreaterThan(10);
    }
  });

  it('builds the uniform error body with the default or a specific message', () => {
    expect(toErrorBody(new DomainError('ORDER_NOT_FOUND'))).toEqual({
      error: { code: 'ORDER_NOT_FOUND', message: ERROR_CATALOGUE.ORDER_NOT_FOUND.message },
    });
    expect(
      toErrorBody(new DomainError('INSUFFICIENT_STOCK', 'Only 2 left.', { productId: 'p' })),
    ).toEqual({
      error: { code: 'INSUFFICIENT_STOCK', message: 'Only 2 left.', details: { productId: 'p' } },
    });
  });
});
