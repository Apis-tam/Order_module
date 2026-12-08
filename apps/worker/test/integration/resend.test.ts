import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { testDatabaseUrl } from '@fena/db/test-support';
import { describe, expect, it } from 'vitest';
import { requestNotificationResend } from '../../src/email/resend';
import type { MailTransport } from '../../src/email/transport';
import {
  countRows,
  FakeMailer,
  notificationOf,
  statusesOf,
  TEST_RETRY_POLICY,
  useWorkerTestEnv,
  waitFor,
} from './helpers';

const t = useWorkerTestEnv();

const settled = (orderId: string) => async () => {
  const notification = await notificationOf(t.pool, orderId);
  return notification.status === 'pending' ? undefined : notification;
};

/** An SMTP server that is down until `repair()` is called. */
function brokenMailer() {
  const inbox = new FakeMailer();
  let broken = true;
  const mailer: MailTransport = {
    send: (message) =>
      broken
        ? Promise.reject(new Error('connect ECONNREFUSED 127.0.0.1:1025'))
        : inbox.send(message),
  };
  return {
    mailer,
    inbox,
    repair: () => {
      broken = false;
    },
  };
}

const TWO_ATTEMPTS = { ...TEST_RETRY_POLICY, emailMaxAttempts: 2 };

describe('manual re-send of failed notifications (NFR-18)', () => {
  it('AC-12-6 a failed notification is queued again, delivered once and becomes sent; statuses unchanged', async () => {
    const smtp = brokenMailer();
    t.startWorker({
      mailer: smtp.mailer,
      settings: { ...t.workerDeps().settings, retryPolicy: TWO_ATTEMPTS },
    });
    const order = await t.paidOrder();
    const failed = await waitFor('email settled', settled(order.id));
    expect(failed).toMatchObject({ status: 'failed', attempts: 2 });

    smtp.repair();
    expect(await requestNotificationResend(t.pool, t.clock.read, failed.id)).toEqual([failed.id]);

    const resent = await waitFor('email sent again', async () => {
      const notification = await notificationOf(t.pool, order.id);
      return notification.status === 'sent' ? notification : undefined;
    });
    expect(resent.attempts).toBe(3); // the history of attempts is kept
    expect(smtp.inbox.delivered).toHaveLength(1);
    expect(await statusesOf(t.pool, order.id)).toEqual({ payment: 'paid', order: 'confirmed' });
    expect(await countRows(t.pool, 'outbox_events', `type = 'NOTIFICATION_RESEND_REQUESTED'`)).toBe(
      1,
    );
  });

  it('without an id it queues every failed notification and leaves the others alone', async () => {
    await t.seed();
    const orders = [await t.createOrder(), await t.createOrder(), await t.createOrder()];
    for (const order of orders) await t.pay(order.id);
    const ids = await Promise.all(orders.map(async (o) => (await notificationOf(t.pool, o.id)).id));
    await t.pool.query(
      `UPDATE notifications SET status = CASE WHEN id = $1 THEN 'sent' ELSE 'failed' END`,
      [ids[0]],
    );

    const queued = await requestNotificationResend(t.pool, t.clock.read);

    expect(queued.sort()).toEqual([ids[1], ids[2]].sort());
    expect(await countRows(t.pool, 'notifications', `status = 'pending'`)).toBe(2);
    expect(await countRows(t.pool, 'notifications', `status = 'sent'`)).toBe(1);
  });

  it('queues nothing for a notification that is not failed', async () => {
    const order = await t.paidOrder();
    const { id } = await notificationOf(t.pool, order.id); // pending

    expect(await requestNotificationResend(t.pool, t.clock.read, id)).toEqual([]);
    expect(await countRows(t.pool, 'outbox_events', `type = 'NOTIFICATION_RESEND_REQUESTED'`)).toBe(
      0,
    );
  });
});

describe('npm run notifications:resend (the script)', () => {
  const run = promisify(execFile);
  const tsx = createRequire(import.meta.url).resolve('tsx/cli');
  const script = fileURLToPath(new URL('../../src/cli/resend-notifications.ts', import.meta.url));
  const resend = (...args: string[]) =>
    run(process.execPath, [tsx, script, ...args], {
      env: { ...process.env, DATABASE_URL: testDatabaseUrl() },
    });

  it('AC-12-6 --id <id> queues that failed notification again', async () => {
    const order = await t.paidOrder();
    const { id } = await notificationOf(t.pool, order.id);
    await t.pool.query(`UPDATE notifications SET status = 'failed' WHERE id = $1`, [id]);

    const { stdout } = await resend('--id', id);

    expect(stdout).toContain(`Queued again (status pending): ${id}`);
    expect((await notificationOf(t.pool, order.id)).status).toBe('pending');
  });

  it('exits with 1 when the notification is not failed, and with 2 for a malformed id', async () => {
    const order = await t.paidOrder();
    const { id } = await notificationOf(t.pool, order.id);

    await expect(resend('--id', id)).rejects.toMatchObject({ code: 1 });
    await expect(resend('--id', 'not-a-uuid')).rejects.toMatchObject({ code: 2 });
  });
});
