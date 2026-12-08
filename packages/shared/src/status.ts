import { DomainError } from './errors';

export const PAYMENT_STATUSES = [
  'pending',
  'paid',
  'refund_pending',
  'refunded',
  'expired',
] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export const ORDER_STATUSES = ['awaiting_payment', 'confirmed', 'cancelled', 'refunded'] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

/** Section 6.1: the order status is a function of the payment status. They change together. */
export const ORDER_STATUS_FOR: Readonly<Record<PaymentStatus, OrderStatus>> = {
  pending: 'awaiting_payment',
  paid: 'confirmed',
  refund_pending: 'confirmed',
  refunded: 'refunded',
  expired: 'cancelled',
};

/**
 * Which side of expiresAt a transition needs: `open` = now < expiresAt, `closed` = now ≥ expiresAt.
 * The SQL guards in @fena/db (transitionOrder) mirror this rule.
 */
export type PaymentWindow = 'open' | 'closed' | 'any';

export interface Transition {
  from: PaymentStatus;
  to: PaymentStatus;
  window: PaymentWindow;
}

/**
 * Section 6.2 transitions that change (or re-check) the order row. T1 is creation; T7 and T8
 * change only the refund record.
 */
export const TRANSITIONS = {
  T2: { from: 'pending', to: 'pending', window: 'open' },
  T3: { from: 'pending', to: 'paid', window: 'open' },
  T4: { from: 'pending', to: 'expired', window: 'closed' },
  T5: { from: 'paid', to: 'refund_pending', window: 'any' },
  T6: { from: 'refund_pending', to: 'refunded', window: 'any' },
} as const satisfies Record<string, Transition>;

export type TransitionId = keyof typeof TRANSITIONS;

export function isAllowedTransition(from: PaymentStatus, to: PaymentStatus): boolean {
  return Object.values(TRANSITIONS).some((t) => t.from === from && t.to === to);
}

/** Section 6.3: what a user can do with an order. */
export const ORDER_ACTIONS = [
  'simulate_payment_success',
  'simulate_payment_failure',
  'request_refund',
] as const;
export type OrderAction = (typeof ORDER_ACTIONS)[number];

export const ACTION_TRANSITION: Readonly<Record<OrderAction, TransitionId>> = {
  simulate_payment_success: 'T3',
  simulate_payment_failure: 'T2',
  request_refund: 'T5',
};

export interface OrderState {
  paymentStatus: PaymentStatus;
  expiresAt: Date;
}

function windowMatches(window: PaymentWindow, expiresAt: Date, now: Date): boolean {
  if (window === 'any') return true;
  const open = now.getTime() < expiresAt.getTime();
  return window === 'open' ? open : !open;
}

export function canApply(transition: Transition, order: OrderState, now: Date): boolean {
  return (
    order.paymentStatus === transition.from &&
    windowMatches(transition.window, order.expiresAt, now)
  );
}

/** The actions allowed now (section 6.3, R2). Used by the API guard and shown by the UI. */
export function availableActions(order: OrderState, now: Date): OrderAction[] {
  return ORDER_ACTIONS.filter((action) =>
    canApply(TRANSITIONS[ACTION_TRANSITION[action]], order, now),
  );
}

/** Explains why an action is rejected with 409. */
export function rejectionFor(order: OrderState, action: OrderAction, now: Date): DomainError {
  const transition = TRANSITIONS[ACTION_TRANSITION[action]];
  if (order.paymentStatus === transition.from && !canApply(transition, order, now)) {
    return new DomainError('PAYMENT_WINDOW_CLOSED', undefined, {
      expiresAt: order.expiresAt.toISOString(),
    });
  }
  return new DomainError(
    'ACTION_NOT_ALLOWED',
    `This action is not available for an order with payment status ${order.paymentStatus}.`,
    { paymentStatus: order.paymentStatus, action },
  );
}
