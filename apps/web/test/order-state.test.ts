import type { OrderDetailsDto } from '@fena/shared';
import { describe, expect, it } from 'vitest';
import { formatRemaining, remainingMs } from '../src/domain/countdown';
import { orderCanStillChange, pollIntervalFor } from '../src/domain/polling';
import { orderDetails } from './fixtures';

describe('polling stop condition (AC-14-4)', () => {
  const cases: [string, Partial<OrderDetailsDto>, boolean][] = [
    ['pending (payment or expiry can happen)', { paymentStatus: 'pending' }, true],
    [
      'paid, email still being sent',
      { paymentStatus: 'paid', orderStatus: 'confirmed', confirmationEmail: email('pending') },
      true,
    ],
    [
      'paid, email sent',
      { paymentStatus: 'paid', orderStatus: 'confirmed', confirmationEmail: email('sent') },
      false,
    ],
    [
      'paid, email failed (only an operator re-send changes it)',
      { paymentStatus: 'paid', orderStatus: 'confirmed', confirmationEmail: email('failed') },
      false,
    ],
    [
      'refund being processed',
      {
        paymentStatus: 'refund_pending',
        orderStatus: 'confirmed',
        confirmationEmail: email('sent'),
        refund: refund('pending'),
      },
      true,
    ],
    [
      'refund failed after all retries (manual follow-up)',
      {
        paymentStatus: 'refund_pending',
        orderStatus: 'confirmed',
        confirmationEmail: email('sent'),
        refund: refund('failed'),
      },
      false,
    ],
    [
      'refunded',
      {
        paymentStatus: 'refunded',
        orderStatus: 'refunded',
        confirmationEmail: email('sent'),
        refund: refund('succeeded'),
      },
      false,
    ],
    ['expired', { paymentStatus: 'expired', orderStatus: 'cancelled' }, false],
  ];

  it.each(cases)('AC-14-4 %s → keeps polling: %s', (_name, overrides, expected) => {
    const order = orderDetails(overrides);
    expect(orderCanStillChange(order)).toBe(expected);
    expect(pollIntervalFor(order)).toBe(expected ? 2500 : false);
  });

  it('AC-14-4 nothing loaded yet → no polling', () => {
    expect(pollIntervalFor(undefined)).toBe(false);
  });
});

describe('countdown to expiresAt (AC-14-6)', () => {
  const order = { expiresAt: '2026-12-06T10:10:00.000Z', serverTime: '2026-12-06T10:00:00.000Z' };

  it('AC-14-6 uses the server time of the response; the client clock only measures the time since', () => {
    // The client clock is 1 hour off: it does not matter.
    const receivedAt = Date.parse('2026-12-06T11:00:00.000Z');
    expect(remainingMs(order, receivedAt, receivedAt)).toBe(600_000);
    expect(remainingMs(order, receivedAt, receivedAt + 125_000)).toBe(475_000);
    expect(remainingMs(order, receivedAt, receivedAt + 700_000)).toBe(0);
  });

  it('AC-14-6 formats the time left as m:ss, rounding up to whole seconds', () => {
    expect(formatRemaining(600_000)).toBe('10:00');
    expect(formatRemaining(475_000)).toBe('7:55');
    expect(formatRemaining(59_001)).toBe('1:00');
    expect(formatRemaining(1)).toBe('0:01');
    expect(formatRemaining(0)).toBe('0:00');
  });
});

function email(status: 'pending' | 'sent' | 'failed'): OrderDetailsDto['confirmationEmail'] {
  return {
    status,
    attempts: status === 'pending' ? 0 : 1,
    lastError: null,
    sentAt: status === 'sent' ? '2026-12-06T10:01:00.000Z' : null,
  };
}

function refund(status: 'pending' | 'succeeded' | 'failed'): OrderDetailsDto['refund'] {
  return {
    status,
    amountMinor: 1200,
    attempts: 1,
    lastError: null,
    createdAt: '2026-12-06T10:02:00.000Z',
  };
}
