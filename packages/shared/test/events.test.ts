import { describe, expect, it } from 'vitest';
import { outboxEventSchema } from '../src/index';

const orderId = '0b6f1c64-3c1f-4a59-9a7e-2b1f4c0f9e11';
const otherId = '1c7e2d75-4d20-4b6a-8b8f-3c2a5d1fa022';

describe('outboxEventSchema', () => {
  it.each([
    { type: 'ORDER_CREATED', payload: { orderId, expiresAt: '2026-12-06T10:10:00.000Z' } },
    { type: 'PAYMENT_SUCCEEDED', payload: { orderId, notificationId: otherId } },
    { type: 'NOTIFICATION_RESEND_REQUESTED', payload: { orderId, notificationId: otherId } },
    { type: 'REFUND_REQUESTED', payload: { orderId, refundId: otherId } },
  ])('accepts $type', (event) => {
    expect(outboxEventSchema.parse(event)).toEqual(event);
  });

  it.each([
    { type: 'ORDER_SHIPPED', payload: { orderId } },
    { type: 'PAYMENT_SUCCEEDED', payload: { orderId } },
    { type: 'REFUND_REQUESTED', payload: { orderId: 'not-a-uuid', refundId: otherId } },
  ])('rejects an unknown type or a malformed payload: $type', (event) => {
    expect(outboxEventSchema.safeParse(event).success).toBe(false);
  });
});
