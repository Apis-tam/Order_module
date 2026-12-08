import { transitionOrder, withTransaction, type Clock, type Pool, type PoolClient } from '@fena/db';
import type { Logger } from 'pino';
import {
  logAttemptOutcome,
  recordFailedAttempt,
  type Attempt,
  type AttemptOutcome,
} from '../attempts';
import type { RefundProvider, RefundRequest } from './provider';

export interface RefundDeps {
  pool: Pool;
  clock: Clock;
  logger: Logger;
  refundProvider: RefundProvider;
}

type RefundRow = Omit<RefundRequest, 'refundId'> & { status: 'pending' | 'succeeded' | 'failed' };

/** Locks the refund, so two deliveries of the same job run one after the other. */
async function lockRefund(tx: PoolClient, refundId: string): Promise<RefundRow | null> {
  const result = await tx.query<RefundRow>(
    `SELECT order_id AS "orderId", amount_minor AS "amountMinor", currency, status
       FROM refunds WHERE id = $1 FOR UPDATE`,
    [refundId],
  );
  return result.rows[0] ?? null;
}

const MESSAGES = {
  done: 'Refund succeeded; order refunded',
  skipped: 'Refund skipped',
  retry: 'Refund attempt failed; retrying with backoff',
  failed:
    'Refund failed; no attempts left. The order stays refund_pending: manual follow-up needed',
} as const;

/**
 * Processes a full refund (BR-13). Success: T6 (order refunded/refunded, refund `succeeded`).
 * A failed attempt is recorded and retried while the order stays refund_pending (T7); the last
 * failed attempt marks the refund `failed` and logs an error for manual follow-up (T8). Only a
 * `pending` refund is processed, so a repeated job never refunds twice (R8, NFR-12).
 * Lock order: refunds -> orders. The API never locks a refund row.
 */
export async function processRefund(
  deps: RefundDeps,
  refundId: string,
  attempt: Attempt,
): Promise<AttemptOutcome> {
  const { pool, clock, logger, refundProvider } = deps;
  const outcome = await withTransaction(pool, async (tx): Promise<AttemptOutcome> => {
    const refund = await lockRefund(tx, refundId);
    if (refund === null) return { kind: 'skipped', reason: 'unknown refund' };
    if (refund.status !== 'pending') {
      return { kind: 'skipped', reason: `refund is already ${refund.status}` };
    }
    const now = await clock(tx);
    try {
      await refundProvider({
        refundId,
        orderId: refund.orderId,
        amountMinor: refund.amountMinor,
        currency: refund.currency,
      });
    } catch (error) {
      return recordFailedAttempt(tx, 'refunds', refundId, error, attempt, now);
    }
    const order = await transitionOrder(tx, 'T6', refund.orderId, now);
    if (order === null) {
      throw new Error(`Order ${refund.orderId} of refund ${refundId} is not refund_pending`);
    }
    await tx.query(
      `UPDATE refunds
          SET status = 'succeeded', attempts = attempts + 1, completed_at = $2, updated_at = $2
        WHERE id = $1`,
      [refundId, now],
    );
    return { kind: 'done' };
  });
  logAttemptOutcome(logger, outcome, { refundId, attempt: attempt.number }, MESSAGES);
  return outcome;
}
