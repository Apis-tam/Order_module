import type { Clock } from './clock';
import { withTransaction, type Pool, type PoolClient } from './pool';
import { transitionOrder } from './transitions';

async function returnStock(tx: PoolClient, orderId: string): Promise<void> {
  // Product rows are locked in product-id byte order, the same order order creation uses.
  const lines = await tx.query<{ productId: string; quantity: number }>(
    `SELECT product_id AS "productId", quantity
       FROM order_items WHERE order_id = $1 ORDER BY product_id COLLATE "C"`,
    [orderId],
  );
  for (const line of lines.rows) {
    await tx.query('UPDATE products SET in_stock = in_stock + $2 WHERE id = $1', [
      line.productId,
      line.quantity,
    ]);
  }
}

/**
 * T4 (pending -> expired / cancelled) with its side effects, in one transaction: return the
 * stock (A4), release the coupon (A6) and add 1 to abandonedOrdersCount (A9).
 * Applies only while the order is pending and now ≥ expiresAt. Returns false and changes nothing
 * otherwise, so running it twice, or after a payment won the race, is safe (NFR-12, A11).
 * Used by the worker's delayed expire-order job and by the expiry sweeper.
 */
export async function expireOrder(pool: Pool, orderId: string, clock: Clock): Promise<boolean> {
  return withTransaction(pool, async (tx) => {
    const order = await transitionOrder(tx, 'T4', orderId, await clock(tx));
    if (order === null) return false;
    await tx.query(
      `UPDATE coupons SET state = 'available', order_id = NULL
        WHERE order_id = $1 AND state = 'reserved'`,
      [orderId],
    );
    await returnStock(tx, orderId);
    await tx.query(
      'UPDATE customers SET abandoned_orders_count = abandoned_orders_count + 1 WHERE id = $1',
      [order.customerId],
    );
    return true;
  });
}
