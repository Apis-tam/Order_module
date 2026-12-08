import {
  ORDER_STATUS_FOR,
  TRANSITIONS,
  type Currency,
  type PaymentWindow,
  type TransitionId,
} from '@fena/shared';
import type { Queryable } from './pool';

/** SQL form of the payment-window rule in @fena/shared (status.ts); $5 is "now". */
const WINDOW_GUARD: Readonly<Record<PaymentWindow, string>> = {
  open: 'AND expires_at > $5',
  closed: 'AND expires_at <= $5',
  any: '',
};

export interface TransitionedOrder {
  id: string;
  customerId: string;
  couponId: number | null;
  totalMinor: number;
  currency: Currency;
}

/**
 * Applies one status transition of section 6.2 as a single conditional UPDATE (R3): it changes
 * the row only if the payment status (and the payment window) are still the expected ones.
 * Returns null when no row matched; the caller then rejects the action with 409 (or 404).
 * Both statuses change together (section 6.1). Concurrent callers serialise on the row lock,
 * and only the first one matches.
 */
export async function transitionOrder(
  q: Queryable,
  transitionId: TransitionId,
  orderId: string,
  now: Date,
): Promise<TransitionedOrder | null> {
  const transition = TRANSITIONS[transitionId];
  const result = await q.query<TransitionedOrder>(
    `UPDATE orders
        SET payment_status = $3, order_status = $4, updated_at = $5
      WHERE id = $1 AND payment_status = $2 ${WINDOW_GUARD[transition.window]}
      RETURNING id, customer_id AS "customerId", coupon_id AS "couponId",
                total_minor AS "totalMinor", currency`,
    [orderId, transition.from, transition.to, ORDER_STATUS_FOR[transition.to], now],
  );
  return result.rows[0] ?? null;
}
