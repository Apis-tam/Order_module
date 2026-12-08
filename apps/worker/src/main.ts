import { createPool, databaseClock } from '@fena/db';
import { pino } from 'pino';
import { loadWorkerConfig } from './config';
import { smtpTransport, withSimulatedFailures } from './email/transport';
import { simulatedRefundProvider } from './refunds/provider';
import { startWorker } from './worker';

/** Running jobs get this long to finish on shutdown; the process exits at SHUTDOWN_TIMEOUT_MS. */
const CLOSE_TIMEOUT_MS = 5_000;
const SHUTDOWN_TIMEOUT_MS = 10_000;

const config = loadWorkerConfig(process.env);
const logger = pino({ level: config.logLevel });
const pool = createPool(config.databaseUrl);
pool.on('error', (error) => {
  logger.error({ err: error }, 'Idle database client error');
});
const smtp = smtpTransport(config.smtp);

const worker = startWorker({
  pool,
  clock: databaseClock,
  logger,
  mailer: withSimulatedFailures(smtp, config.emailFailureRate, Math.random),
  refundProvider: simulatedRefundProvider(config.refundFailureRate, Math.random),
  settings: {
    redis: { url: config.redisUrl, prefix: config.queuePrefix },
    retryPolicy: config.retry,
    outboxPollIntervalMs: config.outboxPollIntervalMs,
    expirySweepIntervalMs: config.expirySweepIntervalMs,
    closeTimeoutMs: CLOSE_TIMEOUT_MS,
  },
});
logger.info(
  {
    queuePrefix: config.queuePrefix,
    emailFailureRate: config.emailFailureRate,
    refundFailureRate: config.refundFailureRate,
    retry: config.retry,
    expirySweepIntervalMs: config.expirySweepIntervalMs,
  },
  'Worker started',
);

let shuttingDown = false;

/** Stops polling, lets running jobs finish, then closes Redis, SMTP and the database pool. */
function shutdown(signal: NodeJS.Signals): void {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'Shutting down');
  setTimeout(() => {
    logger.error('Shutdown timed out; exiting');
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS).unref();
  worker
    .stop()
    .then(async () => {
      smtp.close();
      await pool.end();
      logger.info('Worker stopped');
      process.exit(0);
    })
    .catch((error: unknown) => {
      logger.error({ err: error }, 'Shutdown failed');
      process.exit(1);
    });
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
