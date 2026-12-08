import { withTransaction, type Clock, type Pool } from '@fena/db';
import { outboxEventSchema } from '@fena/shared';
import { z } from 'zod';
import type { Logger } from 'pino';
import { jobFor, type JobSpec, type RetryPolicy } from './jobs';

/** Puts a job on its BullMQ queue; throws when Redis is unreachable. */
export type Enqueue = (job: JobSpec) => Promise<void>;

export interface RelayDeps {
  pool: Pool;
  clock: Clock;
  logger: Logger;
  enqueue: Enqueue;
  retryPolicy: RetryPolicy;
}

export const RELAY_BATCH_SIZE = 100;

/**
 * Publishes one batch of outbox events (ADR-003) in ONE transaction: lock unpublished rows with
 * FOR UPDATE SKIP LOCKED (several worker instances take disjoint batches), enqueue one job per
 * event with jobId = event id, then set published_at. If enqueueing fails (Redis down), the
 * transaction rolls back and the events stay unpublished for the next poll: nothing is lost.
 * If the commit fails after enqueueing, the next poll enqueues again: BullMQ drops the duplicate
 * job id and the handlers are idempotent. Returns the number of events published.
 */
export async function relayOutboxBatch(deps: RelayDeps): Promise<number> {
  const { pool, clock, logger, enqueue, retryPolicy } = deps;
  return withTransaction(pool, async (tx) => {
    const rows = await tx.query<{ id: string; type: string; payload: unknown }>(
      `SELECT id, type, payload FROM outbox_events
        WHERE published_at IS NULL
        ORDER BY created_at, id
        LIMIT $1
        FOR UPDATE SKIP LOCKED`,
      [RELAY_BATCH_SIZE],
    );
    if (rows.rows.length === 0) return 0;
    const now = await clock(tx);
    const published: string[] = [];
    for (const row of rows.rows) {
      const event = outboxEventSchema.safeParse({ type: row.type, payload: row.payload });
      if (!event.success) {
        // A bug or a hand-edited row. Left unpublished (not lost) and reported on every poll.
        logger.error(
          { eventId: row.id, problem: z.prettifyError(event.error) },
          'Malformed outbox event left unpublished',
        );
        continue;
      }
      await enqueue(jobFor(row.id, event.data, now, retryPolicy));
      published.push(row.id);
    }
    await tx.query('UPDATE outbox_events SET published_at = $2 WHERE id = ANY($1::uuid[])', [
      published,
      now,
    ]);
    return published.length;
  });
}
