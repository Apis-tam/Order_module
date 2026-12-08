import type { OutboxEvent } from '@fena/shared';
import type { Queryable } from './pool';

/**
 * Writes an event in the caller's transaction (transactional outbox, ADR-003). The worker's relay
 * publishes it to BullMQ. Used by the API and by the notification re-send script.
 */
export async function insertOutboxEvent(
  tx: Queryable,
  event: OutboxEvent,
  now: Date,
): Promise<void> {
  await tx.query(
    `INSERT INTO outbox_events (type, aggregate_id, payload, created_at)
     VALUES ($1, $2, $3, $4)`,
    [event.type, event.payload.orderId, JSON.stringify(event.payload), now],
  );
}
