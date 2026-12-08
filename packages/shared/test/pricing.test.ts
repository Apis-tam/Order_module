import { describe, expect, it } from 'vitest';
import { calculateOrder, DomainError, type PricingProduct } from '../src/index';

function product(
  id: string,
  category: PricingProduct['category'],
  gbpMinor: number | null,
  eurMinor: number | null = null,
): PricingProduct {
  return { id, name: id, category, priceList: { gbpMinor, eurMinor } };
}

const oakDesk = product('oak-desk', 'furniture', 12995);
const usbHub = product('usb-c-hub', 'electronics', 2499);
const giftWrap = product('gift-wrap', null, 850);

describe('calculateOrder (requirements section 7)', () => {
  it('AC-5-1 reproduces the worked GB example of section 7.1 exactly', () => {
    const result = calculateOrder({
      currency: 'GBP',
      vatRateBp: 2000,
      coupon: { discountBp: 1500, category: 'furniture' },
      lines: [
        { product: oakDesk, quantity: 2 },
        { product: usbHub, quantity: 2 },
        { product: giftWrap, quantity: 1 },
      ],
    });

    expect(
      result.lines.map((l) => [
        l.unitPriceMinor,
        l.quantity,
        l.subtotalMinor,
        l.discountMinor,
        l.taxableMinor,
        l.vatMinor,
        l.totalMinor,
      ]),
    ).toEqual([
      [12995, 2, 25990, 3899, 22091, 4418, 26509],
      [2499, 2, 4998, 0, 4998, 1000, 5998],
      [850, 1, 850, 0, 850, 170, 1020],
    ]);
    expect(result.totals).toEqual({
      subtotalMinor: 31838,
      discountTotalMinor: 3899,
      taxableTotalMinor: 27939,
      vatTotalMinor: 5588,
      totalMinor: 33527,
    });
  });

  it('AC-5-2 IE VAT on a taxable 1050 is 242 (241.5 rounded half-up)', () => {
    const result = calculateOrder({
      currency: 'EUR',
      vatRateBp: 2300,
      coupon: null,
      lines: [{ product: product('p', null, null, 1050), quantity: 1 }],
    });
    expect(result.lines[0]?.vatMinor).toBe(242);
  });

  it('AC-5-3 charges VAT per line, never on the order total (P3)', () => {
    const result = calculateOrder({
      currency: 'GBP',
      vatRateBp: 2000,
      coupon: null,
      lines: [
        { product: product('a', null, 3), quantity: 1 },
        { product: product('b', null, 3), quantity: 1 },
        { product: product('c', null, 3), quantity: 1 },
      ],
    });
    expect(result.totals.vatTotalMinor).toBe(3);
  });

  it('AC-5-4 uses eurMinor prices when the currency is EUR', () => {
    const result = calculateOrder({
      currency: 'EUR',
      vatRateBp: 2000,
      coupon: null,
      lines: [{ product: product('p', null, 1000, 1150), quantity: 2 }],
    });
    expect(result.lines[0]?.unitPriceMinor).toBe(1150);
    expect(result.totals).toEqual({
      subtotalMinor: 2300,
      discountTotalMinor: 0,
      taxableTotalMinor: 2300,
      vatTotalMinor: 460,
      totalMinor: 2760,
    });
  });

  it('AC-3-1 a coupon without category discounts every line', () => {
    const result = calculateOrder({
      currency: 'GBP',
      vatRateBp: 2000,
      coupon: { discountBp: 1000, category: null },
      lines: [
        { product: oakDesk, quantity: 1 },
        { product: usbHub, quantity: 1 },
        { product: giftWrap, quantity: 1 },
      ],
    });
    // round_half_up(12995 * 10%) = 1300 (1299.5), 2499 -> 250 (249.9), 850 -> 85
    expect(result.lines.map((l) => l.discountMinor)).toEqual([1300, 250, 85]);
  });

  it('AC-3-2 a category coupon discounts only lines of that category (P4)', () => {
    const result = calculateOrder({
      currency: 'GBP',
      vatRateBp: 2000,
      coupon: { discountBp: 1000, category: 'furniture' },
      lines: [
        { product: oakDesk, quantity: 1 },
        { product: usbHub, quantity: 1 },
        { product: giftWrap, quantity: 1 },
      ],
    });
    expect(result.lines.map((l) => l.discountMinor)).toEqual([1300, 0, 0]);
  });

  it('AC-3-12 without a coupon every line discount is 0', () => {
    const result = calculateOrder({
      currency: 'GBP',
      vatRateBp: 2000,
      coupon: null,
      lines: [
        { product: oakDesk, quantity: 1 },
        { product: giftWrap, quantity: 3 },
      ],
    });
    expect(result.lines.map((l) => l.discountMinor)).toEqual([0, 0]);
    expect(result.totals.discountTotalMinor).toBe(0);
  });

  it('P6 a 100% coupon gives a zero total', () => {
    const result = calculateOrder({
      currency: 'GBP',
      vatRateBp: 2000,
      coupon: { discountBp: 10000, category: null },
      lines: [{ product: oakDesk, quantity: 3 }],
    });
    expect(result.totals).toEqual({
      subtotalMinor: 38985,
      discountTotalMinor: 38985,
      taxableTotalMinor: 0,
      vatTotalMinor: 0,
      totalMinor: 0,
    });
  });

  it('P6 a decimal percentage is computed exactly (12.5% of 1004 = 125.5 -> 126)', () => {
    const result = calculateOrder({
      currency: 'GBP',
      vatRateBp: 2000,
      coupon: { discountBp: 1250, category: null },
      lines: [{ product: product('p', null, 1004), quantity: 1 }],
    });
    expect(result.lines[0]?.discountMinor).toBe(126);
  });

  it('AC-6-2 order totals equal the sums of the line values', () => {
    const result = calculateOrder({
      currency: 'GBP',
      vatRateBp: 2000,
      coupon: { discountBp: 1500, category: 'furniture' },
      lines: [
        { product: oakDesk, quantity: 7 },
        { product: usbHub, quantity: 3 },
      ],
    });
    const sum = (pick: (l: (typeof result.lines)[number]) => number) =>
      result.lines.reduce((acc, l) => acc + pick(l), 0);
    expect(result.totals).toEqual({
      subtotalMinor: sum((l) => l.subtotalMinor),
      discountTotalMinor: sum((l) => l.discountMinor),
      taxableTotalMinor: sum((l) => l.taxableMinor),
      vatTotalMinor: sum((l) => l.vatMinor),
      totalMinor: sum((l) => l.totalMinor),
    });
    expect(result.totals.totalMinor).toBe(
      result.totals.taxableTotalMinor + result.totals.vatTotalMinor,
    );
  });

  it('AC-1-11 rejects a product without a price in the order currency', () => {
    const gbpOnly = product('gbp-only', null, 1000, null);
    const act = () =>
      calculateOrder({
        currency: 'EUR',
        vatRateBp: 2300,
        coupon: null,
        lines: [{ product: gbpOnly, quantity: 1 }],
      });
    expect(act).toThrow(DomainError);
    expect(act).toThrow(expect.objectContaining({ code: 'PRICE_NOT_AVAILABLE' }));
  });
});
