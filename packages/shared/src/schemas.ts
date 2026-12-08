import { z } from 'zod';
import { COUNTRIES, CURRENCIES } from './domain';

/** Sanity limits on a request (OQ-2 lets the architect set them). */
export const MAX_QUANTITY_PER_LINE = 1000;
export const MAX_LINES_PER_ORDER = 100;

/** OQ-3: trimmed and compared without regard to case. */
export const emailSchema = z.string().trim().toLowerCase().pipe(z.email());

const orderItemSchema = z.strictObject({
  productId: z.string().trim().min(1).max(100),
  quantity: z.int().min(1).max(MAX_QUANTITY_PER_LINE),
});

const itemsSchema = z
  .array(orderItemSchema)
  .min(1)
  .max(MAX_LINES_PER_ORDER)
  .superRefine((items, ctx) => {
    const seen = new Set<string>();
    items.forEach((item, index) => {
      if (seen.has(item.productId)) {
        ctx.addIssue({
          code: 'custom',
          message: `Duplicate product ${item.productId}: use one line per product.`,
          path: [index, 'productId'],
        });
      }
      seen.add(item.productId);
    });
  });

/** One optional coupon code; blank means "no coupon". Matched without regard to case (OQ-3). */
const couponCodeSchema = z
  .string()
  .trim()
  .max(64)
  .nullish()
  .transform((code) => (code ? code : null));

/**
 * The delivery country and the currency the customer chose (A1, A2 as changed on 2026-12-08).
 * Left out or null, the API uses the customer's profile (deliveryCountry, orderCurrency).
 */
const deliveryCountrySchema = z
  .enum(COUNTRIES)
  .nullish()
  .transform((country) => country ?? null);
const currencySchema = z
  .enum(CURRENCIES)
  .nullish()
  .transform((currency) => currency ?? null);

/** Body of POST /api/orders and POST /api/orders/quote. Unknown keys are rejected. */
export const createOrderRequestSchema = z.strictObject({
  email: emailSchema,
  items: itemsSchema,
  couponCode: couponCodeSchema,
  deliveryCountry: deliveryCountrySchema,
  currency: currencySchema,
});
export type CreateOrderRequest = z.infer<typeof createOrderRequestSchema>;

/** Body of POST /api/orders/:id/payments: the simulated provider's answer. */
export const paymentRequestSchema = z.strictObject({
  outcome: z.enum(['success', 'failure']),
});
export type PaymentRequest = z.infer<typeof paymentRequestSchema>;

/** Body of POST /api/orders/:id/refund. A refund is always full, so no amount is accepted. */
export const refundRequestSchema = z.strictObject({});

/** Query of GET /api/orders (A13, OQ-4). */
export const listOrdersQuerySchema = z.object({ email: emailSchema });
