import { expireOrder } from '@fena/db';
import {
  notificationPayloadSchema,
  orderCreatedPayloadSchema,
  refundRequestedPayloadSchema,
} from '@fena/shared';
import { Queue, Worker, type Job } from 'bullmq';
import type { Logger } from 'pino';
import type { Attempt, AttemptOutcome } from './attempts';
import { sendOrderConfirmation, type EmailDeps } from './email/send-confirmation';
import type { QueueName } from './jobs';
import type { Enqueue } from './outbox-relay';
import { processRefund, type RefundDeps } from './refunds/process-refund';

export interface RedisSettings {
  url: string;
  /** BullMQ key prefix: separates environments (and test runs) sharing one Redis. */
  prefix: string;
}

/**
 * Completed jobs are kept for a day, so a re-published event (same job id) is dropped by BullMQ
 * in that window; after it, the idempotent handlers make a duplicate harmless. Failed jobs are
 * kept for a week for inspection.
 */
const DEFAULT_JOB_OPTIONS = {
  removeOnComplete: { age: 24 * 60 * 60 },
  removeOnFail: { age: 7 * 24 * 60 * 60 },
};

/** Jobs of one queue processed in parallel by one worker process. */
const CONCURRENCY = 5;

export interface JobProducer {
  enqueue: Enqueue;
  /** Resolves once Redis is connected. Before that an add would wait instead of failing. */
  waitUntilReady(): Promise<void>;
  close(): Promise<void>;
}

/** The relay's side of BullMQ: one Queue per queue name. */
export function createJobProducer(redis: RedisSettings, logger: Logger): JobProducer {
  // Once connected, an add fails at once while Redis is down (no offline queue), so the relay's
  // transaction rolls back instead of holding its row locks until Redis returns.
  const connection = { url: redis.url, enableOfflineQueue: false };
  const queue = (name: QueueName): Queue => {
    const created = new Queue(name, {
      connection,
      prefix: redis.prefix,
      defaultJobOptions: DEFAULT_JOB_OPTIONS,
    });
    created.on('error', (err) => {
      logger.warn({ err, queue: name }, 'Redis connection error (queue)');
    });
    return created;
  };
  const queues: Readonly<Record<QueueName, Queue>> = {
    'order-expiry': queue('order-expiry'),
    email: queue('email'),
    refunds: queue('refunds'),
  };
  const all = Object.values(queues);
  return {
    enqueue: async (job) => {
      await queues[job.queue].add(job.name, job.data, job.opts);
    },
    waitUntilReady: async () => {
      await Promise.all(all.map((q) => q.waitUntilReady()));
    },
    close: async () => {
      await Promise.all(all.map((q) => q.close()));
    },
  };
}

/** Thrown for a `retry` outcome: BullMQ then runs the job again after the backoff. */
class RetryLater extends Error {}

function attemptOf(job: Job): Attempt {
  return { number: job.attemptsMade + 1, maxAttempts: job.opts.attempts ?? 1 };
}

function settle(outcome: AttemptOutcome): AttemptOutcome {
  if (outcome.kind === 'retry') throw new RetryLater(outcome.error);
  return outcome;
}

export type ProcessorDeps = EmailDeps & RefundDeps;

export interface Processors {
  close(): Promise<void>;
}

/** The consumer side: one BullMQ Worker per queue. Job data is parsed where it enters. */
export function startProcessors(
  deps: ProcessorDeps,
  redis: RedisSettings,
  closeTimeoutMs: number,
): Processors {
  const { pool, clock, logger } = deps;
  const options = {
    connection: { url: redis.url },
    prefix: redis.prefix,
    concurrency: CONCURRENCY,
  };
  const workers = [
    new Worker(
      'order-expiry' satisfies QueueName,
      async (job) => {
        const { orderId } = orderCreatedPayloadSchema.parse(job.data);
        // T4 is conditional: a paid or already expired order is left alone (AC-8-11, AC-8-7).
        const expired = await expireOrder(pool, orderId, clock);
        logger.info({ orderId, expired }, 'Expiry job ran');
        return { expired };
      },
      options,
    ),
    new Worker(
      'email' satisfies QueueName,
      async (job) => {
        const { notificationId } = notificationPayloadSchema.parse(job.data);
        return settle(await sendOrderConfirmation(deps, notificationId, attemptOf(job)));
      },
      options,
    ),
    new Worker(
      'refunds' satisfies QueueName,
      async (job) => {
        const { refundId } = refundRequestedPayloadSchema.parse(job.data);
        return settle(await processRefund(deps, refundId, attemptOf(job)));
      },
      options,
    ),
  ];
  for (const worker of workers) {
    worker.on('error', (err) => {
      logger.warn({ err, queue: worker.name }, 'Redis connection error (worker)');
    });
    worker.on('failed', (job, err) => {
      if (err instanceof RetryLater) return; // already recorded and logged by the handler
      logger.error(
        { err, queue: worker.name, jobId: job?.id, attemptsMade: job?.attemptsMade },
        'Job failed unexpectedly',
      );
    });
  }
  return {
    // Graceful: running jobs finish. Without Redis, BullMQ's close never completes, so it is
    // bounded; a job cut off is detected as stalled and run again (the handlers are idempotent).
    close: async () => {
      let timer: NodeJS.Timeout | undefined;
      const deadline = new Promise<'timeout'>((resolve) => {
        timer = setTimeout(() => {
          resolve('timeout');
        }, closeTimeoutMs);
      });
      const closed = Promise.all(workers.map((worker) => worker.close())).then(() => 'closed');
      const result = await Promise.race([closed, deadline]);
      clearTimeout(timer);
      if (result === 'timeout') {
        logger.warn(
          { closeTimeoutMs },
          'BullMQ workers did not close in time; is Redis reachable?',
        );
      }
    },
  };
}
