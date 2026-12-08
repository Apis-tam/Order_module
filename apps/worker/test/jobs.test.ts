import type { OutboxEvent } from '@fena/shared';
import { describe, expect, it } from 'vitest';
import { jobFor, type RetryPolicy } from '../src/jobs';

const EVENT_ID = '5f0c2a8e-6b1d-4c3e-9f7a-1d2e3f4a5b6c';
const orderId = '0b6f1c64-3c1f-4a59-9a7e-2b1f4c0f9e11';
const otherId = '1c7e2d75-4d20-4b6a-8b8f-3c2a5d1fa022';
const policy: RetryPolicy = { emailMaxAttempts: 5, refundMaxAttempts: 4, backoffMs: 1000 };
const now = new Date('2026-12-06T10:00:00.000Z');
const backoff = { type: 'exponential', delay: 1000 };

describe('jobFor (outbox event -> BullMQ job)', () => {
  it('ORDER_CREATED -> expire-order delayed until expiresAt, job id = event id', () => {
    const event: OutboxEvent = {
      type: 'ORDER_CREATED',
      payload: { orderId, expiresAt: '2026-12-06T10:10:00.000Z' },
    };
    expect(jobFor(EVENT_ID, event, now, policy)).toEqual({
      queue: 'order-expiry',
      name: 'expire-order',
      data: event.payload,
      opts: { jobId: EVENT_ID, delay: 600_000, attempts: 5, backoff },
    });
  });

  it('ORDER_CREATED published after expiresAt -> no negative delay', () => {
    const event: OutboxEvent = {
      type: 'ORDER_CREATED',
      payload: { orderId, expiresAt: '2026-12-06T09:59:00.000Z' },
    };
    expect(jobFor(EVENT_ID, event, now, policy).opts.delay).toBe(0);
  });

  it.each(['PAYMENT_SUCCEEDED', 'NOTIFICATION_RESEND_REQUESTED'] as const)(
    '%s -> send-order-confirmation with the email retry policy',
    (type) => {
      const event: OutboxEvent = { type, payload: { orderId, notificationId: otherId } };
      expect(jobFor(EVENT_ID, event, now, policy)).toEqual({
        queue: 'email',
        name: 'send-order-confirmation',
        data: event.payload,
        opts: { jobId: EVENT_ID, delay: 0, attempts: 5, backoff },
      });
    },
  );

  it('REFUND_REQUESTED -> process-refund with the refund retry policy', () => {
    const event: OutboxEvent = {
      type: 'REFUND_REQUESTED',
      payload: { orderId, refundId: otherId },
    };
    expect(jobFor(EVENT_ID, event, now, policy)).toEqual({
      queue: 'refunds',
      name: 'process-refund',
      data: event.payload,
      opts: { jobId: EVENT_ID, delay: 0, attempts: 4, backoff },
    });
  });
});
