import { describe, expect, it } from 'vitest';
import { assertCouponApplicable, isLineEligible, type Coupon } from '../src/index';

function coupon(overrides: Partial<Coupon> = {}): Coupon {
  return { code: 'K', expired: false, discountBp: 1000, category: null, ...overrides };
}

describe('isLineEligible (section 7 step 3, P4)', () => {
  it.each([
    [null, 'furniture', true],
    [null, 'electronics', true],
    [null, null, true],
    ['furniture', 'furniture', true],
    ['furniture', 'electronics', false],
    ['furniture', null, false],
    ['electronics', null, false],
  ] as const)('coupon %s, product %s -> %s', (couponCategory, productCategory, expected) => {
    expect(isLineEligible(couponCategory, productCategory)).toBe(expected);
  });
});

describe('assertCouponApplicable (A5, OQ-1)', () => {
  it('AC-3-3 rejects an expired coupon', () => {
    expect(() => {
      assertCouponApplicable(coupon({ expired: true }), ['furniture']);
    }).toThrow(expect.objectContaining({ code: 'COUPON_EXPIRED' }));
  });

  it('AC-3-6 rejects a category coupon when no line has that category and names the category', () => {
    expect(() => {
      assertCouponApplicable(coupon({ code: 'TECH20', category: 'electronics' }), [
        'furniture',
        null,
      ]);
    }).toThrow(
      expect.objectContaining({
        code: 'COUPON_NOT_APPLICABLE',
        message: expect.stringContaining('electronics') as unknown,
        details: { couponCode: 'TECH20', couponCategory: 'electronics' },
      }),
    );
  });

  it('accepts a category coupon when at least one line has that category', () => {
    expect(() => {
      assertCouponApplicable(coupon({ category: 'electronics' }), ['furniture', 'electronics']);
    }).not.toThrow();
  });

  it('accepts a coupon without category for any lines', () => {
    expect(() => {
      assertCouponApplicable(coupon(), [null]);
    }).not.toThrow();
  });
});
