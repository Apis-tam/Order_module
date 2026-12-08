import { isLineEligible } from './coupons';
import type { Currency, ProductCategory } from './domain';
import { DomainError } from './errors';
import { applyBasisPoints } from './money';

export interface PricingProduct {
  id: string;
  name: string;
  category: ProductCategory;
  priceList: { gbpMinor: number | null; eurMinor: number | null };
}

export interface PricingInput {
  currency: Currency;
  vatRateBp: number;
  coupon: { discountBp: number; category: ProductCategory } | null;
  lines: readonly { product: PricingProduct; quantity: number }[];
}

export interface PricedLine {
  productId: string;
  productName: string;
  category: ProductCategory;
  unitPriceMinor: number;
  quantity: number;
  subtotalMinor: number;
  discountMinor: number;
  taxableMinor: number;
  vatMinor: number;
  totalMinor: number;
}

export interface OrderTotals {
  subtotalMinor: number;
  discountTotalMinor: number;
  taxableTotalMinor: number;
  vatTotalMinor: number;
  totalMinor: number;
}

export interface PricedOrder {
  lines: PricedLine[];
  totals: OrderTotals;
}

/** Section 7 step 1 (A1): the price in the order currency, or 422. */
export function unitPriceFor(product: PricingProduct, currency: Currency): number {
  const price = currency === 'GBP' ? product.priceList.gbpMinor : product.priceList.eurMinor;
  if (price === null) {
    throw new DomainError(
      'PRICE_NOT_AVAILABLE',
      `Product ${product.name} is not sold in ${currency}.`,
      { productId: product.id, currency },
    );
  }
  return price;
}

function priceLine(input: PricingInput, product: PricingProduct, quantity: number): PricedLine {
  const unitPriceMinor = unitPriceFor(product, input.currency);
  const subtotalMinor = unitPriceMinor * quantity;
  const { coupon } = input;
  const eligible = coupon !== null && isLineEligible(coupon.category, product.category);
  const discountMinor = eligible ? applyBasisPoints(subtotalMinor, coupon.discountBp) : 0;
  const taxableMinor = subtotalMinor - discountMinor;
  const vatMinor = applyBasisPoints(taxableMinor, input.vatRateBp);
  return {
    productId: product.id,
    productName: product.name,
    category: product.category,
    unitPriceMinor,
    quantity,
    subtotalMinor,
    discountMinor,
    taxableMinor,
    vatMinor,
    totalMinor: taxableMinor + vatMinor,
  };
}

function sumLines(lines: readonly PricedLine[]): OrderTotals {
  const totals: OrderTotals = {
    subtotalMinor: 0,
    discountTotalMinor: 0,
    taxableTotalMinor: 0,
    vatTotalMinor: 0,
    totalMinor: 0,
  };
  for (const line of lines) {
    totals.subtotalMinor += line.subtotalMinor;
    totals.discountTotalMinor += line.discountMinor;
    totals.taxableTotalMinor += line.taxableMinor;
    totals.vatTotalMinor += line.vatMinor;
    totals.totalMinor += line.totalMinor;
  }
  return totals;
}

/**
 * The single pricing function (requirements section 7), used by the quote and by order creation.
 * Per line: price → subtotal → discount (half-up) → taxable → VAT (half-up) → total.
 * Order totals are the sums of the line values.
 */
export function calculateOrder(input: PricingInput): PricedOrder {
  const lines = input.lines.map(({ product, quantity }) => priceLine(input, product, quantity));
  return { lines, totals: sumLines(lines) };
}
