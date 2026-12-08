import type { Queryable } from '@fena/db';
import {
  availableActions,
  DomainError,
  type ConfirmationEmailDto,
  type Country,
  type Currency,
  type OrderDetailsDto,
  type OrderStatus,
  type OrderSummaryDto,
  type PaymentAttemptDto,
  type PaymentStatus,
  type PricedLine,
  type ProductCategory,
  type RefundDto,
} from '@fena/shared';
import type { AppDeps } from '../deps';
import { findCustomerByEmail } from './order-draft';

interface OrderRow {
  id: string;
  customerId: string;
  customerName: string;
  customerEmail: string;
  currency: Currency;
  deliveryCountry: Country;
  vatRateBp: number;
  couponCode: string | null;
  couponDiscountBp: number | null;
  couponCategory: ProductCategory;
  subtotalMinor: number;
  discountTotalMinor: number;
  taxableTotalMinor: number;
  vatTotalMinor: number;
  totalMinor: number;
  paymentStatus: PaymentStatus;
  orderStatus: OrderStatus;
  createdAt: Date;
  expiresAt: Date;
}

async function findOrder(q: Queryable, orderId: string): Promise<OrderRow> {
  const result = await q.query<OrderRow>(
    `SELECT o.id, o.customer_id AS "customerId", c.name AS "customerName",
            c.email AS "customerEmail", o.currency, o.delivery_country AS "deliveryCountry",
            o.vat_rate_bp AS "vatRateBp", o.coupon_code AS "couponCode",
            o.coupon_discount_bp AS "couponDiscountBp", o.coupon_category AS "couponCategory",
            o.subtotal_minor AS "subtotalMinor", o.discount_total_minor AS "discountTotalMinor",
            o.taxable_total_minor AS "taxableTotalMinor", o.vat_total_minor AS "vatTotalMinor",
            o.total_minor AS "totalMinor", o.payment_status AS "paymentStatus",
            o.order_status AS "orderStatus", o.created_at AS "createdAt",
            o.expires_at AS "expiresAt"
       FROM orders o JOIN customers c ON c.id = o.customer_id
      WHERE o.id = $1`,
    [orderId],
  );
  const order = result.rows[0];
  if (order === undefined) throw new DomainError('ORDER_NOT_FOUND');
  return order;
}

async function findLines(q: Queryable, orderId: string): Promise<PricedLine[]> {
  const result = await q.query<PricedLine>(
    `SELECT product_id AS "productId", product_name AS "productName",
            product_category AS "category", unit_price_minor AS "unitPriceMinor", quantity,
            subtotal_minor AS "subtotalMinor", discount_minor AS "discountMinor",
            taxable_minor AS "taxableMinor", vat_minor AS "vatMinor", total_minor AS "totalMinor"
       FROM order_items WHERE order_id = $1 ORDER BY line_no`,
    [orderId],
  );
  return result.rows;
}

async function findPaymentAttempts(q: Queryable, orderId: string): Promise<PaymentAttemptDto[]> {
  const result = await q.query<Omit<PaymentAttemptDto, 'createdAt'> & { createdAt: Date }>(
    `SELECT id, outcome, created_at AS "createdAt"
       FROM payment_attempts WHERE order_id = $1 ORDER BY id`,
    [orderId],
  );
  return result.rows.map((a) => ({ ...a, createdAt: a.createdAt.toISOString() }));
}

async function findRefund(q: Queryable, orderId: string): Promise<RefundDto | null> {
  const result = await q.query<Omit<RefundDto, 'createdAt'> & { createdAt: Date }>(
    `SELECT status, amount_minor AS "amountMinor", attempts, last_error AS "lastError",
            created_at AS "createdAt"
       FROM refunds WHERE order_id = $1`,
    [orderId],
  );
  const refund = result.rows[0];
  return refund === undefined ? null : { ...refund, createdAt: refund.createdAt.toISOString() };
}

async function findConfirmationEmail(
  q: Queryable,
  orderId: string,
): Promise<ConfirmationEmailDto | null> {
  const result = await q.query<Omit<ConfirmationEmailDto, 'sentAt'> & { sentAt: Date | null }>(
    `SELECT status, attempts, last_error AS "lastError", sent_at AS "sentAt"
       FROM notifications WHERE order_id = $1 AND type = 'order_confirmation'`,
    [orderId],
  );
  const email = result.rows[0];
  return email === undefined ? null : { ...email, sentAt: email.sentAt?.toISOString() ?? null };
}

/** BR-6, BR-14: the order with its lines, history and the actions allowed now (6.3). */
export async function getOrderDetails(deps: AppDeps, orderId: string): Promise<OrderDetailsDto> {
  const { pool } = deps;
  const order = await findOrder(pool, orderId);
  const [lines, paymentAttempts, refund, confirmationEmail, now] = await Promise.all([
    findLines(pool, orderId),
    findPaymentAttempts(pool, orderId),
    findRefund(pool, orderId),
    findConfirmationEmail(pool, orderId),
    deps.clock(pool),
  ]);
  return {
    id: order.id,
    customer: { id: order.customerId, name: order.customerName, email: order.customerEmail },
    currency: order.currency,
    deliveryCountry: order.deliveryCountry,
    vatRateBp: order.vatRateBp,
    coupon:
      order.couponCode === null || order.couponDiscountBp === null
        ? null
        : {
            code: order.couponCode,
            discountPercentage: order.couponDiscountBp / 100,
            category: order.couponCategory,
          },
    lines,
    totals: {
      subtotalMinor: order.subtotalMinor,
      discountTotalMinor: order.discountTotalMinor,
      taxableTotalMinor: order.taxableTotalMinor,
      vatTotalMinor: order.vatTotalMinor,
      totalMinor: order.totalMinor,
    },
    paymentStatus: order.paymentStatus,
    orderStatus: order.orderStatus,
    createdAt: order.createdAt.toISOString(),
    expiresAt: order.expiresAt.toISOString(),
    paymentAttempts,
    refund,
    confirmationEmail,
    availableActions: availableActions(order, now),
    serverTime: now.toISOString(),
  };
}

/** A13, OQ-4: a known customer's orders, newest first, with failed attempts (A10); unknown email is 404. */
export async function listOrders(deps: AppDeps, email: string): Promise<OrderSummaryDto[]> {
  const customer = await findCustomerByEmail(deps.pool, email);
  const result = await deps.pool.query<
    Omit<OrderSummaryDto, 'createdAt' | 'expiresAt'> & { createdAt: Date; expiresAt: Date }
  >(
    `SELECT o.id, o.created_at AS "createdAt", o.expires_at AS "expiresAt", o.currency,
            o.total_minor AS "totalMinor", o.payment_status AS "paymentStatus",
            o.order_status AS "orderStatus",
            (SELECT count(*)::int FROM payment_attempts a
              WHERE a.order_id = o.id AND a.outcome = 'failed') AS "failedPaymentAttempts"
       FROM orders o WHERE o.customer_id = $1 ORDER BY o.created_at DESC, o.id DESC`,
    [customer.id],
  );
  return result.rows.map((o) => ({
    ...o,
    createdAt: o.createdAt.toISOString(),
    expiresAt: o.expiresAt.toISOString(),
  }));
}
