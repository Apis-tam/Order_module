-- NFR-18 / AC-12-6: the operator re-send script queues a failed notification again through the
-- outbox, with its own event type (the payment did not succeed a second time).
ALTER TABLE outbox_events DROP CONSTRAINT outbox_events_type_check;
ALTER TABLE outbox_events ADD CONSTRAINT outbox_events_type_check CHECK (
  type IN ('ORDER_CREATED', 'PAYMENT_SUCCEEDED', 'NOTIFICATION_RESEND_REQUESTED', 'REFUND_REQUESTED')
);
