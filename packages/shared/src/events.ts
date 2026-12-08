import { z } from 'zod';

/** ORDER_CREATED: the worker schedules the expiry of the order at expiresAt (T4). */
export const orderCreatedPayloadSchema = z.object({
  orderId: z.uuid(),
  expiresAt: z.iso.datetime(),
});

/** PAYMENT_SUCCEEDED and NOTIFICATION_RESEND_REQUESTED: the worker sends this notification. */
export const notificationPayloadSchema = z.object({
  orderId: z.uuid(),
  notificationId: z.uuid(),
});

/** REFUND_REQUESTED: the worker processes this refund (T6-T8). */
export const refundRequestedPayloadSchema = z.object({
  orderId: z.uuid(),
  refundId: z.uuid(),
});

/**
 * Transactional outbox events: written in the same transaction as the state change, published to
 * BullMQ by the worker's outbox relay. The payload is stored as jsonb. The type list is mirrored
 * by the CHECK constraint on outbox_events.type.
 */
export const outboxEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('ORDER_CREATED'), payload: orderCreatedPayloadSchema }),
  z.object({ type: z.literal('PAYMENT_SUCCEEDED'), payload: notificationPayloadSchema }),
  // Written by the operator re-send script (NFR-18), not by the API.
  z.object({
    type: z.literal('NOTIFICATION_RESEND_REQUESTED'),
    payload: notificationPayloadSchema,
  }),
  z.object({ type: z.literal('REFUND_REQUESTED'), payload: refundRequestedPayloadSchema }),
]);

export type OutboxEvent = z.infer<typeof outboxEventSchema>;
export type OutboxEventType = OutboxEvent['type'];
export type OrderCreatedPayload = z.infer<typeof orderCreatedPayloadSchema>;
export type NotificationPayload = z.infer<typeof notificationPayloadSchema>;
export type RefundRequestedPayload = z.infer<typeof refundRequestedPayloadSchema>;
