import { firstRow, withTransaction, type Clock, type Pool, type PoolClient } from '@fena/db';
import type { PricedLine } from '@fena/shared';
import type { Logger } from 'pino';
import {
  logAttemptOutcome,
  recordFailedAttempt,
  type Attempt,
  type AttemptOutcome,
} from '../attempts';
import { renderOrderConfirmation, type ConfirmationEmailData } from './render';
import type { MailTransport } from './transport';

export interface EmailDeps {
  pool: Pool;
  clock: Clock;
  logger: Logger;
  mailer: MailTransport;
}

interface NotificationRow {
  orderId: string;
  status: 'pending' | 'sent' | 'failed';
  recipient: string;
}

/** Locks the notification, so two deliveries of the same job run one after the other (AC-10-4). */
async function lockNotification(tx: PoolClient, id: string): Promise<NotificationRow | null> {
  const result = await tx.query<NotificationRow>(
    `SELECT order_id AS "orderId", status, recipient FROM notifications WHERE id = $1 FOR UPDATE`,
    [id],
  );
  return result.rows[0] ?? null;
}

async function loadEmailData(tx: PoolClient, orderId: string): Promise<ConfirmationEmailData> {
  const order = await tx.query<Omit<ConfirmationEmailData, 'orderId' | 'lines'>>(
    `SELECT c.name AS "customerName", o.currency, o.delivery_country AS "deliveryCountry",
            o.vat_rate_bp AS "vatRateBp",
            o.coupon_code AS "couponCode",
            json_build_object('subtotalMinor', o.subtotal_minor,
                              'discountTotalMinor', o.discount_total_minor,
                              'taxableTotalMinor', o.taxable_total_minor,
                              'vatTotalMinor', o.vat_total_minor,
                              'totalMinor', o.total_minor) AS totals
       FROM orders o JOIN customers c ON c.id = o.customer_id
      WHERE o.id = $1`,
    [orderId],
  );
  const lines = await tx.query<PricedLine>(
    `SELECT product_id AS "productId", product_name AS "productName",
            product_category AS "category", unit_price_minor AS "unitPriceMinor", quantity,
            subtotal_minor AS "subtotalMinor", discount_minor AS "discountMinor",
            taxable_minor AS "taxableMinor", vat_minor AS "vatMinor", total_minor AS "totalMinor"
       FROM order_items WHERE order_id = $1 ORDER BY line_no`,
    [orderId],
  );
  return { orderId, ...firstRow(order), lines: lines.rows };
}

const MESSAGES = {
  done: 'Order confirmation email sent',
  skipped: 'Order confirmation email skipped',
  retry: 'Order confirmation email failed; retrying with backoff',
  failed:
    'Order confirmation email failed; no attempts left. Re-send it with npm run notifications:resend',
} as const;

/**
 * BR-10 to BR-12: sends one order confirmation email. Only a `pending` notification is sent, so a
 * repeated job does nothing once it is `sent` (AC-10-4) or `failed` (until re-sent, AC-12-6).
 * A failed send is recorded and retried; the last failed attempt marks it `failed` (AC-11-2).
 * The row stays locked while the message is sent. Order and payment status are never touched
 * (BR-11).
 */
export async function sendOrderConfirmation(
  deps: EmailDeps,
  notificationId: string,
  attempt: Attempt,
): Promise<AttemptOutcome> {
  const { pool, clock, logger, mailer } = deps;
  const outcome = await withTransaction(pool, async (tx): Promise<AttemptOutcome> => {
    const notification = await lockNotification(tx, notificationId);
    if (notification === null) return { kind: 'skipped', reason: 'unknown notification' };
    if (notification.status !== 'pending') {
      return { kind: 'skipped', reason: `notification is already ${notification.status}` };
    }
    const now = await clock(tx);
    const content = renderOrderConfirmation(await loadEmailData(tx, notification.orderId));
    try {
      await mailer.send({ to: notification.recipient, ...content });
    } catch (error) {
      return recordFailedAttempt(tx, 'notifications', notificationId, error, attempt, now);
    }
    await tx.query(
      `UPDATE notifications
          SET status = 'sent', attempts = attempts + 1, sent_at = $2, updated_at = $2
        WHERE id = $1`,
      [notificationId, now],
    );
    return { kind: 'done' };
  });
  logAttemptOutcome(logger, outcome, { notificationId, attempt: attempt.number }, MESSAGES);
  return outcome;
}
