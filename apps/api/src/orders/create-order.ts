import { firstRow, insertOutboxEvent, withTransaction, type PoolClient } from '@fena/db';
import {
  DomainError,
  ORDER_STATUS_FOR,
  type CreateOrderRequest,
  type PricedLine,
} from '@fena/shared';
import type { AppDeps } from '../deps';
import { prepareOrder, type OrderDraft } from './order-draft';

async function insertOrder(
  tx: PoolClient,
  draft: OrderDraft,
  createdAt: Date,
  expiresAt: Date,
): Promise<string> {
  const { coupon, priced } = draft;
  const result = await tx.query<{ id: string }>(
    `INSERT INTO orders (
       customer_id, currency, delivery_country, vat_rate_bp,
       coupon_id, coupon_code, coupon_discount_bp, coupon_category,
       subtotal_minor, discount_total_minor, taxable_total_minor, vat_total_minor, total_minor,
       payment_status, order_status, created_at, expires_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $16)
     RETURNING id`,
    [
      draft.customer.id,
      draft.currency,
      draft.deliveryCountry,
      draft.vatRateBp,
      coupon?.id ?? null,
      coupon?.code ?? null,
      coupon?.discountBp ?? null,
      coupon?.category ?? null,
      priced.totals.subtotalMinor,
      priced.totals.discountTotalMinor,
      priced.totals.taxableTotalMinor,
      priced.totals.vatTotalMinor,
      priced.totals.totalMinor,
      'pending',
      ORDER_STATUS_FOR.pending,
      createdAt,
      expiresAt,
    ],
  );
  return firstRow(result).id;
}

/** A6: reserve the coupon only if no other order holds it (conditional update, AC-3-10). */
async function reserveCoupon(tx: PoolClient, couponId: number, orderId: string): Promise<void> {
  const result = await tx.query(
    `UPDATE coupons SET state = 'reserved', order_id = $2
      WHERE id = $1 AND state = 'available'`,
    [couponId, orderId],
  );
  if (result.rowCount === 0) throw new DomainError('COUPON_UNAVAILABLE');
}

/**
 * A3, A4: one conditional update per line; all-or-nothing through the transaction (AC-1-7).
 * Rows are locked in product-id byte order (as expireOrder does with COLLATE "C"), so that
 * concurrent orders and expiries cannot deadlock.
 */
async function reserveStock(tx: PoolClient, lines: readonly PricedLine[]): Promise<void> {
  const sorted = [...lines].sort((a, b) => (a.productId < b.productId ? -1 : 1));
  for (const line of sorted) {
    const result = await tx.query(
      `UPDATE products SET in_stock = in_stock - $2
        WHERE id = $1 AND (allow_selling_when_out_of_stock OR in_stock >= $2)`,
      [line.productId, line.quantity],
    );
    if (result.rowCount === 0) {
      throw new DomainError('INSUFFICIENT_STOCK', `Not enough stock for ${line.productName}.`, {
        productId: line.productId,
      });
    }
  }
}

async function insertOrderItems(
  tx: PoolClient,
  orderId: string,
  lines: readonly PricedLine[],
): Promise<void> {
  for (const [index, line] of lines.entries()) {
    await tx.query(
      `INSERT INTO order_items (
         order_id, line_no, product_id, product_name, product_category, unit_price_minor,
         quantity, subtotal_minor, discount_minor, taxable_minor, vat_minor, total_minor)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [
        orderId,
        index + 1,
        line.productId,
        line.productName,
        line.category,
        line.unitPriceMinor,
        line.quantity,
        line.subtotalMinor,
        line.discountMinor,
        line.taxableMinor,
        line.vatMinor,
        line.totalMinor,
      ],
    );
  }
}

/**
 * T1: validates, prices and creates an order in ONE transaction: the order with its price
 * snapshot, the coupon and stock reservations, and the ORDER_CREATED outbox event.
 * Any rejection rolls everything back. Returns the new order id.
 */
export async function createOrder(deps: AppDeps, request: CreateOrderRequest): Promise<string> {
  return withTransaction(deps.pool, async (tx) => {
    const draft = await prepareOrder(tx, request, deps.config.vatRatesBp);
    const now = await deps.clock(tx);
    const expiresAt = new Date(now.getTime() + deps.config.orderPaymentTtlSeconds * 1000);
    const orderId = await insertOrder(tx, draft, now, expiresAt);
    // Lock order everywhere: orders -> coupons -> products -> customers.
    if (draft.coupon !== null) await reserveCoupon(tx, draft.coupon.id, orderId);
    await reserveStock(tx, draft.priced.lines);
    await insertOrderItems(tx, orderId, draft.priced.lines);
    await insertOutboxEvent(
      tx,
      { type: 'ORDER_CREATED', payload: { orderId, expiresAt: expiresAt.toISOString() } },
      now,
    );
    return orderId;
  });
}
