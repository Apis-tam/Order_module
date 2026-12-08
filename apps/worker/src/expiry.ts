import { expireOrder, type Clock, type Pool } from '@fena/db';

const SWEEP_BATCH_SIZE = 100;

/**
 * The expiry safety net (BR-9, AC-9-2, AC-9-3): applies T4 to every pending order whose
 * expiresAt has passed, in batches, until none is left. It reads only the database, so it works
 * after a restart or when Redis has lost the delayed jobs. expireOrder is conditional, so a
 * concurrent sweeper, delayed job or payment is safe. Returns the ids of the orders it expired.
 */
export async function sweepExpiredOrders(pool: Pool, clock: Clock): Promise<string[]> {
  const expired: string[] = [];
  for (;;) {
    const due = await pool.query<{ id: string }>(
      `SELECT id FROM orders
        WHERE payment_status = 'pending' AND expires_at <= $1
        ORDER BY expires_at LIMIT $2`,
      [await clock(pool), SWEEP_BATCH_SIZE],
    );
    const before = expired.length;
    for (const { id } of due.rows) {
      if (await expireOrder(pool, id, clock)) expired.push(id);
    }
    // A short batch is the last one; a batch where nothing expired means others got there first.
    if (due.rows.length < SWEEP_BATCH_SIZE || expired.length === before) return expired;
  }
}
