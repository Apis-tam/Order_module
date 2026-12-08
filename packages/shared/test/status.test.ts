import { describe, expect, it } from 'vitest';
import {
  availableActions,
  isAllowedTransition,
  ORDER_STATUS_FOR,
  rejectionFor,
  type PaymentStatus,
} from '../src/index';

const createdAt = new Date('2026-12-06T10:00:00Z');
const expiresAt = new Date('2026-12-06T10:10:00Z');
const beforeExpiry = new Date('2026-12-06T10:09:59.999Z');

function order(paymentStatus: PaymentStatus) {
  return { paymentStatus, expiresAt };
}

describe('order status mapping (section 6.1)', () => {
  it('maps every payment status to its order status', () => {
    expect(ORDER_STATUS_FOR).toEqual({
      pending: 'awaiting_payment',
      paid: 'confirmed',
      refund_pending: 'confirmed',
      refunded: 'refunded',
      expired: 'cancelled',
    });
  });
});

describe('allowed transitions (section 6.2)', () => {
  it.each([
    ['pending', 'pending'],
    ['pending', 'paid'],
    ['pending', 'expired'],
    ['paid', 'refund_pending'],
    ['refund_pending', 'refunded'],
  ] as const)('%s -> %s is allowed', (from, to) => {
    expect(isAllowedTransition(from, to)).toBe(true);
  });

  it.each([
    ['expired', 'paid'],
    ['paid', 'expired'],
    ['paid', 'paid'],
    ['refunded', 'refund_pending'],
    ['refund_pending', 'paid'],
    ['pending', 'refund_pending'],
    ['expired', 'pending'],
  ] as const)('%s -> %s is not allowed', (from, to) => {
    expect(isAllowedTransition(from, to)).toBe(false);
  });
});

describe('availableActions (section 6.3)', () => {
  it('AC-14-5 a pending order inside the payment window offers both payment simulations', () => {
    expect(availableActions(order('pending'), createdAt)).toEqual([
      'simulate_payment_success',
      'simulate_payment_failure',
    ]);
    expect(availableActions(order('pending'), beforeExpiry)).toHaveLength(2);
  });

  it('AC-8-9 a pending order at or after expiresAt offers nothing', () => {
    expect(availableActions(order('pending'), expiresAt)).toEqual([]);
  });

  it('AC-14-5 a paid order offers only the refund request', () => {
    expect(availableActions(order('paid'), createdAt)).toEqual(['request_refund']);
    // The payment window does not matter after payment.
    expect(availableActions(order('paid'), new Date('2027-01-01T00:00:00Z'))).toEqual([
      'request_refund',
    ]);
  });

  it.each(['refund_pending', 'refunded', 'expired'] as const)(
    'AC-14-5 a %s order offers no action',
    (status) => {
      expect(availableActions(order(status), createdAt)).toEqual([]);
    },
  );
});

describe('rejectionFor (409 explanations)', () => {
  it('AC-8-9 payment of a pending order after expiresAt -> PAYMENT_WINDOW_CLOSED', () => {
    expect(rejectionFor(order('pending'), 'simulate_payment_success', expiresAt).code).toBe(
      'PAYMENT_WINDOW_CLOSED',
    );
    expect(rejectionFor(order('pending'), 'simulate_payment_failure', expiresAt).code).toBe(
      'PAYMENT_WINDOW_CLOSED',
    );
  });

  it('AC-7-4 payment of a paid order -> ACTION_NOT_ALLOWED naming the status', () => {
    const error = rejectionFor(order('paid'), 'simulate_payment_success', createdAt);
    expect(error.code).toBe('ACTION_NOT_ALLOWED');
    expect(error.message).toContain('paid');
    expect(error.details).toEqual({ paymentStatus: 'paid', action: 'simulate_payment_success' });
  });

  it('AC-13-3 refund of a pending order -> ACTION_NOT_ALLOWED', () => {
    expect(rejectionFor(order('pending'), 'request_refund', createdAt).code).toBe(
      'ACTION_NOT_ALLOWED',
    );
  });
});
