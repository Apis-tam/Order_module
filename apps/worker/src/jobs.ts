import type {
  NotificationPayload,
  OrderCreatedPayload,
  OutboxEvent,
  RefundRequestedPayload,
} from '@fena/shared';

/** One queue per kind of work, so each can be retried and scaled on its own. */
export const QUEUE_NAMES = ['order-expiry', 'email', 'refunds'] as const;
export type QueueName = (typeof QUEUE_NAMES)[number];

/** Attempts and the base delay of the exponential backoff (1 s, 2 s, 4 s, ... by default). */
export interface RetryPolicy {
  emailMaxAttempts: number;
  refundMaxAttempts: number;
  backoffMs: number;
}

/** expire-order only fails on infrastructure errors (database down); the sweeper backs it up. */
const EXPIRY_JOB_ATTEMPTS = 5;

export interface JobOptions {
  /** The outbox event id: BullMQ ignores a second job with the same id (dedup on re-publish). */
  jobId: string;
  delay: number;
  attempts: number;
  backoff: { type: 'exponential'; delay: number };
}

/** A BullMQ job: where it goes, what it carries (an outbox payload) and how it is retried. */
export type JobSpec =
  | { queue: 'order-expiry'; name: 'expire-order'; data: OrderCreatedPayload; opts: JobOptions }
  | { queue: 'email'; name: 'send-order-confirmation'; data: NotificationPayload; opts: JobOptions }
  | { queue: 'refunds'; name: 'process-refund'; data: RefundRequestedPayload; opts: JobOptions };

/** Maps an outbox event to the job that carries out its side effect. */
export function jobFor(
  eventId: string,
  event: OutboxEvent,
  now: Date,
  policy: RetryPolicy,
): JobSpec {
  const opts = (attempts: number, delay = 0): JobOptions => ({
    jobId: eventId,
    delay,
    attempts,
    backoff: { type: 'exponential', delay: policy.backoffMs },
  });
  switch (event.type) {
    case 'ORDER_CREATED': {
      const untilExpiry = Date.parse(event.payload.expiresAt) - now.getTime();
      return {
        queue: 'order-expiry',
        name: 'expire-order',
        data: event.payload,
        opts: opts(EXPIRY_JOB_ATTEMPTS, Math.max(0, untilExpiry)),
      };
    }
    case 'PAYMENT_SUCCEEDED':
    case 'NOTIFICATION_RESEND_REQUESTED':
      return {
        queue: 'email',
        name: 'send-order-confirmation',
        data: event.payload,
        opts: opts(policy.emailMaxAttempts),
      };
    case 'REFUND_REQUESTED':
      return {
        queue: 'refunds',
        name: 'process-refund',
        data: event.payload,
        opts: opts(policy.refundMaxAttempts),
      };
  }
}
