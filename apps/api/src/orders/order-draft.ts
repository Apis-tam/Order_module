import type { Queryable } from '@fena/db';
import {
  assertCouponApplicable,
  calculateOrder,
  DomainError,
  parseCountry,
  parseCurrency,
  type Country,
  type CreateOrderRequest,
  type Currency,
  type PricedOrder,
  type PricingInput,
  type PricingProduct,
  type ProductCategory,
  type QuoteDto,
} from '@fena/shared';
import type { AppDeps } from '../deps';

export interface DraftCustomer {
  id: string;
  name: string;
  email: string;
}

interface CouponRow {
  id: number;
  code: string;
  expired: boolean;
  discountBp: number;
  category: ProductCategory;
}

/** Everything order creation needs, validated and priced, before anything is reserved. */
export interface OrderDraft {
  customer: DraftCustomer;
  currency: Currency;
  deliveryCountry: Country;
  vatRateBp: number;
  coupon: CouponRow | null;
  priced: PricedOrder;
}

export async function findCustomerByEmail(
  q: Queryable,
  email: string,
): Promise<DraftCustomer & { deliveryCountry: string; orderCurrency: string }> {
  const result = await q.query<DraftCustomer & { deliveryCountry: string; orderCurrency: string }>(
    `SELECT id, name, email, delivery_country AS "deliveryCountry",
            order_currency AS "orderCurrency"
       FROM customers WHERE lower(email) = lower($1)`,
    [email],
  );
  const customer = result.rows[0];
  if (customer === undefined) throw new DomainError('CUSTOMER_NOT_FOUND');
  return customer;
}

/** Loads the requested products in request order; 422 lists every unknown product id. */
async function resolveLines(
  q: Queryable,
  items: CreateOrderRequest['items'],
): Promise<PricingInput['lines']> {
  const result = await q.query<{
    id: string;
    name: string;
    category: ProductCategory;
    gbpMinor: number | null;
    eurMinor: number | null;
  }>(
    `SELECT id, name, category, price_gbp_minor AS "gbpMinor", price_eur_minor AS "eurMinor"
       FROM products WHERE id = ANY($1::text[])`,
    [items.map((item) => item.productId)],
  );
  const byId = new Map<string, PricingProduct>(
    result.rows.map((p) => [
      p.id,
      {
        id: p.id,
        name: p.name,
        category: p.category,
        priceList: { gbpMinor: p.gbpMinor, eurMinor: p.eurMinor },
      },
    ]),
  );
  const lines: { product: PricingProduct; quantity: number }[] = [];
  const missing: string[] = [];
  for (const item of items) {
    const product = byId.get(item.productId);
    if (product === undefined) missing.push(item.productId);
    else lines.push({ product, quantity: item.quantity });
  }
  if (missing.length > 0) {
    throw new DomainError('PRODUCT_NOT_FOUND', undefined, { productIds: missing });
  }
  return lines;
}

/** A5, N2: the coupon must belong to this customer; another customer's code looks unknown. */
async function findCoupon(q: Queryable, customerId: string, code: string): Promise<CouponRow> {
  const result = await q.query<CouponRow>(
    `SELECT id, code, expired, discount_bp AS "discountBp", category
       FROM coupons WHERE customer_id = $1 AND lower(code) = lower($2)`,
    [customerId, code],
  );
  const coupon = result.rows[0];
  if (coupon === undefined) throw new DomainError('COUPON_INVALID');
  return coupon;
}

/**
 * Validates and prices an order request (BR-1 … BR-5) without reserving anything. The delivery
 * country and the currency come from the request, or from the customer's profile when it has none.
 * Shared by the quote and by order creation, so both use the same pricing (OQ-5).
 */
export async function prepareOrder(
  q: Queryable,
  request: CreateOrderRequest,
  vatRatesBp: AppDeps['config']['vatRatesBp'],
): Promise<OrderDraft> {
  const customer = await findCustomerByEmail(q, request.email);
  // A1, A2: the customer's choice wins; the profile is the default.
  const deliveryCountry = request.deliveryCountry ?? parseCountry(customer.deliveryCountry);
  const currency = request.currency ?? parseCurrency(customer.orderCurrency);
  const lines = await resolveLines(q, request.items);
  const coupon =
    request.couponCode === null ? null : await findCoupon(q, customer.id, request.couponCode);
  if (coupon !== null) {
    assertCouponApplicable(
      coupon,
      lines.map((line) => line.product.category),
    );
  }
  const vatRateBp = vatRatesBp[deliveryCountry];
  return {
    customer: { id: customer.id, name: customer.name, email: customer.email },
    currency,
    deliveryCountry,
    vatRateBp,
    coupon,
    priced: calculateOrder({ currency, vatRateBp, coupon, lines }),
  };
}

export function toQuoteDto(draft: OrderDraft): QuoteDto {
  const { coupon } = draft;
  return {
    currency: draft.currency,
    deliveryCountry: draft.deliveryCountry,
    vatRateBp: draft.vatRateBp,
    coupon:
      coupon === null
        ? null
        : {
            code: coupon.code,
            discountPercentage: coupon.discountBp / 100,
            category: coupon.category,
          },
    lines: draft.priced.lines,
    totals: draft.priced.totals,
  };
}
