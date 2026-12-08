import nodemailer from 'nodemailer';
import { failsThisTime, type RandomSource } from '../simulated-failure';
import type { EmailContent } from './render';

export interface EmailMessage extends EmailContent {
  to: string;
}

/** Sends one email or throws. The handler does not know whether it is SMTP or a test fake. */
export interface MailTransport {
  send(message: EmailMessage): Promise<void>;
}

export interface SmtpSettings {
  host: string;
  port: number;
  from: string;
}

/**
 * SMTP to the local mail catcher (Mailpit in docker-compose; AC-12-5): no TLS, no auth.
 * Short timeouts, because the notification row stays locked while a message is being sent.
 */
export function smtpTransport(settings: SmtpSettings): MailTransport & { close(): void } {
  const transporter = nodemailer.createTransport({
    host: settings.host,
    port: settings.port,
    secure: false,
    ignoreTLS: true,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 30_000,
  });
  return {
    send: async (message) => {
      await transporter.sendMail({ from: settings.from, ...message });
    },
    close: () => {
      transporter.close();
    },
  };
}

/** EMAIL_FAILURE_RATE: fails a share of sends before they reach the transport (NFR-16). */
export function withSimulatedFailures(
  transport: MailTransport,
  rate: number,
  random: RandomSource,
): MailTransport {
  return {
    send: async (message) => {
      if (failsThisTime(rate, random)) {
        throw new Error('Simulated email delivery failure (EMAIL_FAILURE_RATE)');
      }
      await transport.send(message);
    },
  };
}
