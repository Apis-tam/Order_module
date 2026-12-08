import { afterEach, describe, expect, it } from 'vitest';
import { smtpTransport } from '../../src/email/transport';
import { startSmtpSink, type SmtpSink } from '../support/smtp-sink';
import { notificationOf, useWorkerTestEnv, waitFor } from './helpers';

const t = useWorkerTestEnv();

let sink: SmtpSink | undefined;
afterEach(async () => {
  await sink?.close();
  sink = undefined;
});

describe('SMTP transport (nodemailer to a local mail catcher)', () => {
  it('AC-10-1 AC-12-5 the confirmation reaches the local SMTP server, addressed to the customer', async () => {
    sink = await startSmtpSink();
    const smtp = smtpTransport({ host: '127.0.0.1', port: sink.port, from: 'orders@fena.local' });
    t.startWorker({ mailer: smtp });
    const order = await t.paidOrder();

    await waitFor('email sent', async () => (await notificationOf(t.pool, order.id)).sentAt);
    smtp.close();

    expect(sink.messages).toHaveLength(1);
    const [message] = sink.messages;
    expect(message?.to).toEqual(['c@example.com']);
    expect(message?.raw).toContain(`Subject: Order confirmed: ${order.id}`);
    expect(message?.raw).toContain('From: orders@fena.local');
    expect(message?.raw).toContain('multipart/alternative');
    expect(message?.raw).toContain('text/plain');
    expect(message?.raw).toContain('text/html');
  });

  it('a refused connection is a failed attempt, not a crash', async () => {
    sink = await startSmtpSink();
    const port = sink.port;
    await sink.close(); // nothing listens on that port any more
    sink = undefined;
    const smtp = smtpTransport({ host: '127.0.0.1', port, from: 'orders@fena.local' });

    await expect(
      smtp.send({ to: 'c@example.com', subject: 's', text: 't', html: '<p>t</p>' }),
    ).rejects.toThrow(/ECONNREFUSED/);
    smtp.close();
  });
});
