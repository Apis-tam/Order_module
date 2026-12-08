import { randomUUID } from 'node:crypto';
import {
  createPool,
  loadSeedData,
  type Pool,
  type SeedCustomerInput,
  type SeedProductInput,
} from '@fena/db';
import {
  customerFixture,
  productFixture,
  resetDatabase,
  testDatabaseUrl,
  TestClock,
} from '@fena/db/test-support';
import { DEFAULT_VAT_RATES_BP, type OrderDetailsDto } from '@fena/shared';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { pino } from 'pino';
import supertest from 'supertest';
import { afterAll, afterEach, beforeEach, expect } from 'vitest';
// The worker consumes what the API writes: the tests drive the real API to produce the outbox
// events, so the contract between the two is exercised, not re-implemented in fixtures.
import { createApp } from '../../../api/src/app';
import {
  createJobProducer,
  startProcessors,
  type JobProducer,
  type Processors,
  type RedisSettings,
} from '../../src/bullmq';
import type { EmailMessage, MailTransport } from '../../src/email/transport';
import type { QueueName, RetryPolicy } from '../../src/jobs';
import type { RefundProvider } from '../../src/refunds/provider';
import { startWorker, type RunningWorker, type WorkerDeps } from '../../src/worker';

export const START = '2026-12-06T10:00:00.000Z';
export const TTL_SECONDS = 600;

/** Short backoff so that retries take milliseconds, not seconds. */
export const TEST_RETRY_POLICY: RetryPolicy = {
  emailMaxAttempts: 5,
  refundMaxAttempts: 5,
  backoffMs: 10,
};

export function testRedisUrl(): string {
  return process.env.TEST_REDIS_URL ?? process.env.REDIS_URL ?? 'redis://127.0.0.1:6379';
}

/** A mail transport that keeps what it is given. */
export class FakeMailer implements MailTransport {
  readonly delivered: EmailMessage[] = [];

  send(message: EmailMessage): Promise<void> {
    this.delivered.push(message);
    return Promise.resolve();
  }
}

/** A random source that returns `values` in order, then repeats the last one. */
export function scriptedRandom(values: number[]): () => number {
  let index = 0;
  return () => {
    const value = values[Math.min(index, values.length - 1)] ?? 0;
    index += 1;
    return value;
  };
}

export const succeedingRefundProvider: RefundProvider = () => Promise.resolve();

export interface LogEntry {
  level: number;
  msg: string;
  [field: string]: unknown;
}

export const LOG_LEVEL_ERROR = 50;

export const customer = customerFixture({
  id: 'c',
  name: 'Anna Smith',
  email: 'c@example.com',
  discountCoupons: [{ code: 'ALL10', expired: false, discountPercentage: 10, category: null }],
});

/** Everything a worker integration test needs; one per test file. */
export function useWorkerTestEnv() {
  const pool = createPool(testDatabaseUrl(), { max: 20 });
  const clock = new TestClock(START);
  const logs: LogEntry[] = [];
  const logger = pino(
    { level: 'debug' },
    {
      write: (line: string) => {
        logs.push(JSON.parse(line) as LogEntry);
      },
    },
  );
  const redis: RedisSettings = {
    url: testRedisUrl(),
    prefix: `fena-test-${randomUUID().slice(0, 8)}`,
  };
  const redisClient = new Redis(redis.url);
  const app = createApp({
    pool,
    clock: clock.read,
    config: { orderPaymentTtlSeconds: TTL_SECONDS, vatRatesBp: DEFAULT_VAT_RATES_BP },
    logger: pino({ level: 'silent' }),
  });
  const http = () => supertest.agent(app);
  const cleanups: (() => Promise<void>)[] = [];

  async function deleteRedisKeys(): Promise<void> {
    const keys = await redisClient.keys(`${redis.prefix}:*`);
    if (keys.length > 0) await redisClient.del(...keys);
  }

  function track<T extends object>(resource: T, close: (resource: T) => Promise<void>): T {
    cleanups.push(() => close(resource));
    return resource;
  }

  beforeEach(async () => {
    await resetDatabase(pool);
    await deleteRedisKeys();
    clock.set(START);
    logs.length = 0;
  });
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  });
  afterAll(async () => {
    await deleteRedisKeys();
    redisClient.disconnect();
    await pool.end();
  });

  const env = {
    pool,
    clock,
    logs,
    redis,
    http,
    /** The default customer `c` (coupon ALL10) and product `p` (10 in stock), plus extras. */
    seed: async (data: { customers?: SeedCustomerInput[]; products?: SeedProductInput[] } = {}) => {
      await loadSeedData(pool, {
        customers: [customer, ...(data.customers ?? [])],
        products: [productFixture({ id: 'p', inStock: 10 }), ...(data.products ?? [])],
      });
    },
    createOrder: async (body: object = {}): Promise<OrderDetailsDto> => {
      const response = await http()
        .post('/api/orders')
        .send({ email: 'c@example.com', items: [{ productId: 'p', quantity: 1 }], ...body });
      expect(response.status, JSON.stringify(response.body)).toBe(201);
      return (response.body as { order: OrderDetailsDto }).order;
    },
    pay: async (orderId: string, outcome: 'success' | 'failure' = 'success') => {
      const response = await http().post(`/api/orders/${orderId}/payments`).send({ outcome });
      expect(response.status, JSON.stringify(response.body)).toBe(200);
    },
    orderDetails: async (orderId: string): Promise<OrderDetailsDto> => {
      const response = await http().get(`/api/orders/${orderId}`);
      expect(response.status, JSON.stringify(response.body)).toBe(200);
      return (response.body as { order: OrderDetailsDto }).order;
    },
    requestRefund: async (orderId: string) => {
      const response = await http().post(`/api/orders/${orderId}/refund`).send();
      expect(response.status, JSON.stringify(response.body)).toBe(202);
    },
    /** A paid order of customer `c` (seeds the default data first). */
    paidOrder: async (): Promise<OrderDetailsDto> => {
      await env.seed();
      const order = await env.createOrder();
      await env.pay(order.id);
      return order;
    },
    /** Worker dependencies with test defaults; override what the test is about. */
    workerDeps: (overrides: Partial<WorkerDeps> = {}): WorkerDeps => ({
      pool,
      clock: clock.read,
      logger,
      mailer: new FakeMailer(),
      refundProvider: succeedingRefundProvider,
      settings: {
        redis,
        retryPolicy: TEST_RETRY_POLICY,
        outboxPollIntervalMs: 20,
        expirySweepIntervalMs: 50,
        closeTimeoutMs: 1000,
      },
      ...overrides,
    }),
    /** The whole worker (relay, sweeper, processors); stopped after the test. */
    startWorker: (overrides: Partial<WorkerDeps> = {}): RunningWorker =>
      track(startWorker(env.workerDeps(overrides)), (worker) => worker.stop()),
    /** Only the BullMQ processors: no relay, no sweeper. */
    startProcessors: (overrides: Partial<WorkerDeps> = {}): Processors =>
      track(startProcessors(env.workerDeps(overrides), redis, 1000), (processors) =>
        processors.close(),
      ),
    producer: (): JobProducer =>
      track(createJobProducer(redis, logger), (producer) => producer.close()),
    /** A queue handle for inspecting jobs. */
    queue: (name: QueueName): Queue =>
      track(new Queue(name, { connection: { url: redis.url }, prefix: redis.prefix }), (queue) =>
        queue.close(),
      ),
  };
  return env;
}

/** Polls until `check` returns a value other than undefined, null or false; fails after `timeoutMs`. */
export async function waitFor<T>(
  description: string,
  check: () => Promise<T | undefined | null | false>,
  timeoutMs = 10_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value !== undefined && value !== null && value !== false) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for: ${description}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

export async function scalar<T>(pool: Pool, sql: string, params: unknown[] = []): Promise<T> {
  const result = await pool.query<{ value: T }>(sql, params);
  const row = result.rows[0];
  if (row === undefined) throw new Error(`No row for: ${sql}`);
  return row.value;
}

export const statusesOf = (pool: Pool, orderId: string) =>
  scalar<{ payment: string; order: string }>(
    pool,
    `SELECT json_build_object('payment', payment_status, 'order', order_status) AS value
       FROM orders WHERE id = $1`,
    [orderId],
  );

export interface NotificationState {
  id: string;
  status: 'pending' | 'sent' | 'failed';
  attempts: number;
  lastError: string | null;
  sentAt: string | null;
}

export const notificationOf = (pool: Pool, orderId: string) =>
  scalar<NotificationState>(
    pool,
    `SELECT json_build_object('id', id, 'status', status, 'attempts', attempts,
                              'lastError', last_error, 'sentAt', sent_at) AS value
       FROM notifications WHERE order_id = $1`,
    [orderId],
  );

export interface RefundState {
  id: string;
  status: 'pending' | 'succeeded' | 'failed';
  attempts: number;
  lastError: string | null;
  amountMinor: number;
}

export const refundOf = (pool: Pool, orderId: string) =>
  scalar<RefundState>(
    pool,
    `SELECT json_build_object('id', id, 'status', status, 'attempts', attempts,
                              'lastError', last_error, 'amountMinor', amount_minor) AS value
       FROM refunds WHERE order_id = $1`,
    [orderId],
  );

export const countRows = (pool: Pool, table: string, where = 'true', params: unknown[] = []) =>
  scalar<number>(pool, `SELECT count(*)::int AS value FROM ${table} WHERE ${where}`, params);

export const unpublishedEvents = (pool: Pool) =>
  countRows(pool, 'outbox_events', 'published_at IS NULL');

export const stockOf = (pool: Pool, productId: string) =>
  scalar<number>(pool, 'SELECT in_stock AS value FROM products WHERE id = $1', [productId]);

export const countersOf = (pool: Pool, customerId: string) =>
  scalar<{ completed: number; abandoned: number }>(
    pool,
    `SELECT json_build_object('completed', completed_orders_count,
                              'abandoned', abandoned_orders_count) AS value
       FROM customers WHERE id = $1`,
    [customerId],
  );

export const couponStateOf = (pool: Pool, customerId: string, code: string) =>
  scalar<string>(
    pool,
    'SELECT state AS value FROM coupons WHERE customer_id = $1 AND lower(code) = lower($2)',
    [customerId, code],
  );
