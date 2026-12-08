import { describe, expect, it } from 'vitest';
import { loadWorkerConfig } from '../src/config';

const DATABASE_URL = 'postgres://u:p@localhost:5432/fena';

describe('loadWorkerConfig', () => {
  it('applies the documented defaults (NFR-16, attempts 5, sweep every 60 s)', () => {
    expect(loadWorkerConfig({ DATABASE_URL })).toEqual({
      databaseUrl: DATABASE_URL,
      redisUrl: 'redis://127.0.0.1:6379',
      queuePrefix: 'fena',
      logLevel: 'info',
      smtp: { host: '127.0.0.1', port: 1025, from: 'Fena Orders <orders@fena.local>' },
      emailFailureRate: 0,
      refundFailureRate: 0,
      retry: { emailMaxAttempts: 5, refundMaxAttempts: 5, backoffMs: 1000 },
      outboxPollIntervalMs: 1000,
      expirySweepIntervalMs: 60_000,
    });
  });

  it('reads every setting from the environment', () => {
    const config = loadWorkerConfig({
      DATABASE_URL,
      REDIS_URL: 'redis://redis:6379',
      QUEUE_PREFIX: 'demo',
      LOG_LEVEL: 'debug',
      SMTP_HOST: 'mailpit',
      SMTP_PORT: '2525',
      EMAIL_FROM: 'shop@example.com',
      EMAIL_FAILURE_RATE: '0.5',
      REFUND_FAILURE_RATE: '1',
      EMAIL_MAX_ATTEMPTS: '3',
      REFUND_MAX_ATTEMPTS: '4',
      RETRY_BACKOFF_MS: '250',
      OUTBOX_POLL_INTERVAL_MS: '500',
      EXPIRY_SWEEP_INTERVAL_MS: '30000',
    });
    expect(config).toMatchObject({
      redisUrl: 'redis://redis:6379',
      queuePrefix: 'demo',
      logLevel: 'debug',
      smtp: { host: 'mailpit', port: 2525, from: 'shop@example.com' },
      emailFailureRate: 0.5,
      refundFailureRate: 1,
      retry: { emailMaxAttempts: 3, refundMaxAttempts: 4, backoffMs: 250 },
      outboxPollIntervalMs: 500,
      expirySweepIntervalMs: 30_000,
    });
  });

  it.each([
    ['DATABASE_URL', undefined],
    ['EMAIL_FAILURE_RATE', '1.5'],
    ['REFUND_FAILURE_RATE', '-0.1'],
    ['EMAIL_MAX_ATTEMPTS', '0'],
    ['QUEUE_PREFIX', 'has:colon'],
    ['SMTP_PORT', '70000'],
  ])('rejects an invalid %s', (name, value) => {
    expect(() => loadWorkerConfig({ DATABASE_URL, [name]: value })).toThrow(name);
  });
});
