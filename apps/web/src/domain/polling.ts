import type { OrderDetailsDto, OrderSummaryDto } from '@fena/shared';

/** How often a page re-reads an order while a background process can still change it. */
export const ORDER_POLL_INTERVAL_MS = 2500;

type OrderProgress = Pick<OrderDetailsDto, 'paymentStatus' | 'refund' | 'confirmationEmail'>;

/**
 * AC-14-4: true while the worker or the payment window can still change what the details page
 * shows. A failed email or a failed refund waits for an operator, so polling stops there.
 */
export function orderCanStillChange(order: OrderProgress): boolean {
  if (order.paymentStatus === 'pending') return true;
  if (order.paymentStatus === 'refund_pending' && order.refund?.status === 'pending') return true;
  return order.confirmationEmail?.status === 'pending';
}

/** For TanStack Query's refetchInterval: poll while the order can change, stop otherwise. */
export function pollIntervalFor(order: OrderProgress | undefined): number | false {
  return order !== undefined && orderCanStillChange(order) ? ORDER_POLL_INTERVAL_MS : false;
}

/** The list has only the payment status: poll while any order is pending or being refunded. */
export function listPollIntervalFor(
  orders: readonly OrderSummaryDto[] | undefined,
): number | false {
  const changing = orders?.some(
    (order) => order.paymentStatus === 'pending' || order.paymentStatus === 'refund_pending',
  );
  return changing === true ? ORDER_POLL_INTERVAL_MS : false;
}
