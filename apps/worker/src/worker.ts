import type { Logger } from 'pino';
import {
  createJobProducer,
  startProcessors,
  type ProcessorDeps,
  type RedisSettings,
} from './bullmq';
import { sweepExpiredOrders } from './expiry';
import type { RetryPolicy } from './jobs';
import { RELAY_BATCH_SIZE, relayOutboxBatch } from './outbox-relay';
import { startPolling, type PollingLoop } from './polling';

export interface WorkerSettings {
  redis: RedisSettings;
  retryPolicy: RetryPolicy;
  outboxPollIntervalMs: number;
  expirySweepIntervalMs: number;
  /** How long stop() waits for running jobs (and for Redis) before it gives up. */
  closeTimeoutMs: number;
}

export type WorkerDeps = ProcessorDeps & { settings: WorkerSettings };

export interface RunningWorker {
  /** Stops polling, waits for running jobs, closes the Redis connections. */
  stop(): Promise<void>;
}

function logTickError(logger: Logger, loop: string) {
  return (err: unknown) => {
    logger.error({ err, loop }, 'Polling tick failed; retrying at the next interval');
  };
}

/**
 * The background process (NFR-8, NFR-9): outbox relay, expiry sweeper and the BullMQ processors
 * for expiry, email and refunds. Holds no state another instance needs; several can run.
 */
export function startWorker(deps: WorkerDeps): RunningWorker {
  const { pool, clock, logger, settings } = deps;
  const producer = createJobProducer(settings.redis, logger);
  const processors = startProcessors(deps, settings.redis, settings.closeTimeoutMs);

  // The sweeper reads only the database, so it runs whether Redis is up or not (AC-9-3).
  const sweeper = startPolling(
    async () => {
      const orderIds = await sweepExpiredOrders(pool, clock);
      if (orderIds.length > 0) logger.info({ orderIds }, 'Expiry sweeper expired overdue orders');
      return false;
    },
    settings.expirySweepIntervalMs,
    logTickError(logger, 'expiry-sweeper'),
  );

  let relay: PollingLoop | undefined;
  let stopping = false;
  const relayDeps = {
    pool,
    clock,
    logger,
    enqueue: producer.enqueue,
    retryPolicy: settings.retryPolicy,
  };
  void producer.waitUntilReady().then(
    () => {
      if (stopping) return;
      relay = startPolling(
        async () => (await relayOutboxBatch(relayDeps)) === RELAY_BATCH_SIZE,
        settings.outboxPollIntervalMs,
        logTickError(logger, 'outbox-relay'),
      );
      logger.info('Connected to Redis; outbox relay started');
    },
    (err: unknown) => {
      logger.error({ err }, 'Redis connection for the outbox relay failed');
    },
  );

  return {
    stop: async () => {
      stopping = true;
      await sweeper.stop();
      await relay?.stop();
      await processors.close();
      await producer.close();
    },
  };
}
