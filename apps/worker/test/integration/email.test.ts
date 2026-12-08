import { formatMoney } from '@fena/shared';
import { describe, expect, it } from 'vitest';
import { sendOrderConfirmation } from '../../src/email/send-confirmation';
import { withSimulatedFailures, type MailTransport } from '../../src/email/transport';
import { relayOutboxBatch } from '../../src/outbox-relay';
import {
  countRows,
  FakeMailer,
  LOG_LEVEL_ERROR,
  notificationOf,
  scriptedRandom,
  statusesOf,
  TEST_RETRY_POLICY,
  unpublishedEvents,
  useWorkerTestEnv,
  waitFor,
} from './helpers';

const t = useWorkerTestEnv();

const PAID = { payment: 'paid', order: 'confirmed' };

const settled = (orderId: string) => async () => {
  const notification = await notificationOf(t.pool, orderId);
  return notification.status === 'pending' ? undefined : notification;
};

describe('order confirmation email', () => {
  it('AC-7-1 AC-10-1 sends one email with the order details to the customer after payment', async () => {
    const mailer = new FakeMailer();
    t.startWorker({ mailer });
    const order = await t.paidOrder();

    const notification = await waitFor('email settled', settled(order.id));

    expect(notification).toMatchObject({ status: 'sent', attempts: 1, lastError: null });
    expect(notification.sentAt).not.toBeNull();
    expect(mailer.delivered).toHaveLength(1);
    const [email] = mailer.delivered;
    expect(email?.to).toBe('c@example.com');
    expect(email?.subject).toContain(order.id);
    expect(email?.text).toContain(`Order ID: ${order.id}`);
    expect(email?.text).toContain(`Total paid: ${formatMoney(order.totals.totalMinor, 'GBP')}`);
    expect(email?.html).toContain(formatMoney(order.totals.vatTotalMinor, 'GBP'));
    expect(await statusesOf(t.pool, order.id)).toEqual(PAID);
    // The order details page shows what the worker recorded.
    const shown = (await t.orderDetails(order.id)).confirmationEmail;
    expect(shown).toMatchObject({ status: 'sent', attempts: 1, lastError: null });
    expect(Date.parse(shown?.sentAt ?? '')).toBe(Date.parse(notification.sentAt ?? ''));
  });

  it('AC-12-1 transient failures are retried with backoff; sent after N + 1 attempts; statuses never change', async () => {
    const order = await t.paidOrder();
    const delivered = new FakeMailer();
    // EMAIL_FAILURE_RATE 0.5 with a scripted random source: fail, fail, then succeed.
    const simulated = withSimulatedFailures(delivered, 0.5, scriptedRandom([0.1, 0.1, 0.9]));
    const attempts: { at: number; statuses: unknown }[] = [];
    const observing: MailTransport = {
      send: async (message) => {
        attempts.push({ at: Date.now(), statuses: await statusesOf(t.pool, order.id) });
        await simulated.send(message);
      },
    };
    t.startWorker({ mailer: observing });

    const notification = await waitFor('email settled', settled(order.id));

    expect(notification).toMatchObject({
      status: 'sent',
      attempts: 3,
      lastError: 'Simulated email delivery failure (EMAIL_FAILURE_RATE)',
    });
    expect(delivered.delivered).toHaveLength(1);
    expect(attempts.map((attempt) => attempt.statuses)).toEqual([PAID, PAID, PAID]);
    // Exponential backoff with a 10 ms base: the gaps are at least 10 ms and 20 ms.
    const [first = 0, second = 0, third = 0] = attempts.map((attempt) => attempt.at);
    expect(second - first).toBeGreaterThanOrEqual(10);
    expect(third - second).toBeGreaterThanOrEqual(20);
    expect(await statusesOf(t.pool, order.id)).toEqual(PAID);
  });

  it('AC-11-2 AC-12-4 EMAIL_FAILURE_RATE = 1: failed after the last attempt; payment stays paid', async () => {
    const mailer = withSimulatedFailures(new FakeMailer(), 1, Math.random);
    const retryPolicy = { ...TEST_RETRY_POLICY, emailMaxAttempts: 3 };
    t.startWorker({ mailer, settings: { ...t.workerDeps().settings, retryPolicy } });
    const order = await t.paidOrder();

    const notification = await waitFor('email settled', settled(order.id));

    expect(notification).toMatchObject({
      status: 'failed',
      attempts: 3,
      lastError: 'Simulated email delivery failure (EMAIL_FAILURE_RATE)',
      sentAt: null,
    });
    expect(await statusesOf(t.pool, order.id)).toEqual(PAID);
    expect((await t.orderDetails(order.id)).confirmationEmail).toMatchObject({
      status: 'failed',
      attempts: 3,
    });
    expect(
      t.logs.some(
        (entry) =>
          entry.level === LOG_LEVEL_ERROR &&
          entry.notificationId === notification.id &&
          entry.msg.includes('notifications:resend'),
      ),
    ).toBe(true);
    // AC-11-3: a paid order whose email failed can still be refunded.
    await t.requestRefund(order.id);
  });

  it('AC-10-4 a second delivery of the job after the email was sent sends nothing', async () => {
    const mailer = new FakeMailer();
    t.startWorker({ mailer });
    const order = await t.paidOrder();
    const { id: notificationId } = await waitFor('email settled', settled(order.id));

    await t.producer().enqueue({
      queue: 'email',
      name: 'send-order-confirmation',
      data: { orderId: order.id, notificationId },
      opts: {
        jobId: 'redelivery',
        delay: 0,
        attempts: 1,
        backoff: { type: 'exponential', delay: 10 },
      },
    });
    const job = await waitFor('redelivery done', async () => {
      const found = await t.queue('email').getJob('redelivery');
      return (await found?.isCompleted()) === true ? found : undefined;
    });

    expect(job.returnvalue).toEqual({ kind: 'skipped', reason: 'notification is already sent' });
    expect(mailer.delivered).toHaveLength(1);
    expect(await countRows(t.pool, 'notifications')).toBe(1);
  });

  it('AC-10-4 two deliveries at the same moment send one email (row lock)', async () => {
    const order = await t.paidOrder();
    const { id } = await notificationOf(t.pool, order.id);
    const mailer = new FakeMailer();
    const deps = t.workerDeps({ mailer });
    const attempt = { number: 1, maxAttempts: 5 };

    const outcomes = await Promise.all([
      sendOrderConfirmation(deps, id, attempt),
      sendOrderConfirmation(deps, id, attempt),
    ]);

    expect(outcomes.map((outcome) => outcome.kind).sort()).toEqual(['done', 'skipped']);
    expect(mailer.delivered).toHaveLength(1);
  });

  it('AC-12-2 the worker was down when the payment succeeded: the email is sent when it starts', async () => {
    const order = await t.paidOrder();
    expect((await notificationOf(t.pool, order.id)).status).toBe('pending');

    const mailer = new FakeMailer();
    t.startWorker({ mailer });

    expect((await waitFor('email settled', settled(order.id))).status).toBe('sent');
    expect(mailer.delivered).toHaveLength(1);
  });

  it('AC-12-3 Redis was down when the payment succeeded: the email is sent after recovery', async () => {
    const order = await t.paidOrder(); // the API wrote only to the database
    const redisDown = () => Promise.reject(new Error("Stream isn't writeable"));
    await expect(
      relayOutboxBatch({ ...t.workerDeps(), enqueue: redisDown, retryPolicy: TEST_RETRY_POLICY }),
    ).rejects.toThrow();
    expect(await unpublishedEvents(t.pool)).toBe(2);

    const mailer = new FakeMailer();
    t.startWorker({ mailer }); // Redis is reachable again

    expect((await waitFor('email settled', settled(order.id))).status).toBe('sent');
    expect(mailer.delivered).toHaveLength(1);
  });

  it('AC-10-2 a failed payment attempt sends no email', async () => {
    const mailer = new FakeMailer();
    t.startWorker({ mailer });
    await t.seed();
    const order = await t.createOrder();
    await t.pay(order.id, 'failure');

    await waitFor('outbox drained', async () => (await unpublishedEvents(t.pool)) === 0);

    expect(await countRows(t.pool, 'notifications')).toBe(0);
    expect(await countRows(t.pool, 'outbox_events', `type <> 'ORDER_CREATED'`)).toBe(0);
    expect(mailer.delivered).toHaveLength(0);
  });
});
