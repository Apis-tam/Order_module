import type { PoolClient } from '@fena/db';
import type { Logger } from 'pino';

/** One try of a retried operation (email send, refund). `number` starts at 1. */
export interface Attempt {
  number: number;
  maxAttempts: number;
}

/** What one try did. Only `retry` makes the queue run the job again (with backoff). */
export type AttemptOutcome =
  | { kind: 'done' }
  | { kind: 'skipped'; reason: string }
  | { kind: 'retry'; error: string }
  | { kind: 'failed'; error: string };

const MAX_ERROR_LENGTH = 500;

export function errorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.slice(0, MAX_ERROR_LENGTH);
}

/**
 * Records a failed try on a notification or refund row, in the caller's transaction: attempts + 1
 * and the last error. On the last attempt the row becomes `failed` and stays so (R8, R9, T7, T8).
 */
export async function recordFailedAttempt(
  tx: PoolClient,
  table: 'notifications' | 'refunds',
  id: string,
  error: unknown,
  attempt: Attempt,
  now: Date,
): Promise<AttemptOutcome> {
  const lastAttempt = attempt.number >= attempt.maxAttempts;
  const message = errorMessage(error);
  await tx.query(
    `UPDATE ${table}
        SET attempts = attempts + 1, last_error = $2, updated_at = $4,
            status = CASE WHEN $3 THEN 'failed' ELSE status END
      WHERE id = $1`,
    [id, message, lastAttempt, now],
  );
  return lastAttempt ? { kind: 'failed', error: message } : { kind: 'retry', error: message };
}

const LOG_LEVEL: Readonly<Record<AttemptOutcome['kind'], 'info' | 'warn' | 'error'>> = {
  done: 'info',
  skipped: 'info',
  retry: 'warn',
  // Exhausted retries need an operator (R8, R9): logged as an error.
  failed: 'error',
};

/** Logs one try at the level its outcome needs, with the error or skip reason attached. */
export function logAttemptOutcome(
  logger: Logger,
  outcome: AttemptOutcome,
  context: object,
  messages: Readonly<Record<AttemptOutcome['kind'], string>>,
): void {
  const { kind, ...details } = outcome;
  logger[LOG_LEVEL[kind]]({ ...context, ...details }, messages[kind]);
}
