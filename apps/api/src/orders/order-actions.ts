import {
  firstRow,
  insertOutboxEvent,
  transitionOrder,
  withTransaction,
  type PoolClient,
  type Queryable,
} from '@fena/db';
import {
  ACTION_TRANSITION,
  DomainError,
  rejectionFor,
  type OrderAction,
  type PaymentAttemptDto,
  type PaymentRequest,
  type PaymentStatus,
} from '@fena/shared';
import type { AppDeps } from '../deps';

/** After a conditional update matched no row: 404 if the order is unknown, else 409 with why. */
async function rejection(
  q: Queryable,
  orderId: string,
  action: OrderAction,
  now: Date,
): Promise<DomainError> {
  const result = await q.query<{ paymentStatus: PaymentStatus; expiresAt: Date }>(
    `SELECT payment_status AS "paymentStatus", expires_at AS "expiresAt"
       FROM orders WHERE id = $1`,
    [orderId],
  );
  const order = result.rows[0];
  return order === undefined
    ? new DomainError('ORDER_NOT_FOUND')
    : rejectionFor(order, action, now);
}

/** Runs the transition of `action` in the caller's transaction, or throws 404/409. */
async function applyAction(tx: PoolClient, orderId: string, action: OrderAction, now: Date) {
  const order = await transitionOrder(tx, ACTION_TRANSITION[action], orderId, now);
  if (order === null) throw await rejection(tx, orderId, action, now);
  return order;
}

/** T3 side effects (A6, A9, BR-10): coupon used, counter +1, confirmation email queued. */
async function confirmPayment(
  tx: PoolClient,
  order: { id: string; customerId: string; couponId: number | null },
  now: Date,
): Promise<void> {
  if (order.couponId !== null) {
    const used = await tx.query(
      `UPDATE coupons SET state = 'used' WHERE id = $1 AND order_id = $2 AND state = 'reserved'`,
      [order.couponId, order.id],
    );
    if (used.rowCount !== 1) throw new Error(`Coupon of order ${order.id} is not reserved by it`);
  }
  const customer = await tx.query<{ email: string }>(
    `UPDATE customers SET completed_orders_count = completed_orders_count + 1
      WHERE id = $1 RETURNING email`,
    [order.customerId],
  );
  const notification = await tx.query<{ id: string }>(
    `INSERT INTO notifications (order_id, type, recipient, created_at, updated_at)
     VALUES ($1, 'order_confirmation', $2, $3, $3) RETURNING id`,
    [order.id, firstRow(customer).email, now],
  );
  await insertOutboxEvent(
    tx,
    {
      type: 'PAYMENT_SUCCEEDED',
      payload: { orderId: order.id, notificationId: firstRow(notification).id },
    },
    now,
  );
}

/**
 * T2 / T3: records a simulated payment attempt in ONE transaction. Accepted only while the order
 * is pending and now < expiresAt (R2); otherwise 409 and nothing is recorded (R5).
 */
export async function recordPaymentAttempt(
  deps: AppDeps,
  orderId: string,
  request: PaymentRequest,
): Promise<PaymentAttemptDto> {
  const succeeded = request.outcome === 'success';
  return withTransaction(deps.pool, async (tx) => {
    const now = await deps.clock(tx);
    const action = succeeded ? 'simulate_payment_success' : 'simulate_payment_failure';
    const order = await applyAction(tx, orderId, action, now);
    if (succeeded) await confirmPayment(tx, order, now);
    const attempt = await tx.query<{ id: number; createdAt: Date }>(
      `INSERT INTO payment_attempts (order_id, outcome, created_at)
       VALUES ($1, $2, $3) RETURNING id, created_at AS "createdAt"`,
      [orderId, succeeded ? 'success' : 'failed', now],
    );
    const row = firstRow(attempt);
    return {
      id: row.id,
      outcome: succeeded ? 'success' : 'failed',
      createdAt: row.createdAt.toISOString(),
    };
  });
}

/**
 * T5: a full refund request (BR-13) in ONE transaction: paid -> refund_pending, a refund record
 * for the order total, and the REFUND_REQUESTED outbox event. The worker completes it.
 */
export async function requestRefund(deps: AppDeps, orderId: string): Promise<void> {
  await withTransaction(deps.pool, async (tx) => {
    const now = await deps.clock(tx);
    const order = await applyAction(tx, orderId, 'request_refund', now);
    const refund = await tx.query<{ id: string }>(
      `INSERT INTO refunds (order_id, amount_minor, currency, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $4) RETURNING id`,
      [order.id, order.totalMinor, order.currency, now],
    );
    await insertOutboxEvent(
      tx,
      { type: 'REFUND_REQUESTED', payload: { orderId, refundId: firstRow(refund).id } },
      now,
    );
  });
}
