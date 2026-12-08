import { createPool, databaseClock } from '@fena/db';
import { pino } from 'pino';
import { createApp } from './app';
import { loadConfig } from './config';

const SHUTDOWN_TIMEOUT_MS = 10_000;

const config = loadConfig(process.env);
const logger = pino({ level: config.logLevel });
const pool = createPool(config.databaseUrl);
pool.on('error', (error) => {
  logger.error({ err: error }, 'Idle database client error');
});

const app = createApp({ pool, clock: databaseClock, config, logger });
const server = app.listen(config.port, (error?: Error) => {
  if (error) {
    logger.fatal({ err: error }, 'API failed to start');
    process.exit(1);
  }
  logger.info({ port: config.port }, 'API listening');
});

let shuttingDown = false;

/** Stops accepting connections, lets in-flight requests finish, then closes the pool. */
function shutdown(signal: NodeJS.Signals): void {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'Shutting down');
  setTimeout(() => {
    logger.error('Shutdown timed out; exiting');
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS).unref();
  server.close((error) => {
    pool
      .end()
      .catch((poolError: unknown) => {
        logger.error({ err: poolError }, 'Closing the database pool failed');
      })
      .finally(() => {
        process.exit(error ? 1 : 0);
      });
  });
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
