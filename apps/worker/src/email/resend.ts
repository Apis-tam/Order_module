import { insertOutboxEvent, withTransaction, type Clock, type Pool } from '@fena/db';

/**
 * NFR-18, R9, AC-12-6: puts failed confirmation emails back into the pipeline. In ONE
 * transaction each `failed` notification (all of them, or only `notificationId`) becomes
 * `pending` and gets a NOTIFICATION_RESEND_REQUESTED outbox event; the relay then queues a fresh
 * job with the full number of attempts. attempts and last_error are kept as history.
 * Returns the ids of the notifications queued again.
 */
export async function requestNotificationResend(
  pool: Pool,
  clock: Clock,
  notificationId?: string,
): Promise<string[]> {
  return withTransaction(pool, async (tx) => {
    const now = await clock(tx);
    const reset = await tx.query<{ id: string; orderId: string }>(
      `UPDATE notifications SET status = 'pending', updated_at = $2
        WHERE status = 'failed' AND ($1::uuid IS NULL OR id = $1::uuid)
        RETURNING id, order_id AS "orderId"`,
      [notificationId ?? null, now],
    );
    for (const { id, orderId } of reset.rows) {
      await insertOutboxEvent(
        tx,
        { type: 'NOTIFICATION_RESEND_REQUESTED', payload: { orderId, notificationId: id } },
        now,
      );
    }
    return reset.rows.map((row) => row.id);
  });
}
