import { createPool, loadSeedData, type Pool, type SeedData } from '@fena/db';
import { resetDatabase, testDatabaseUrl, TestClock } from '@fena/db/test-support';
import { DEFAULT_VAT_RATES_BP, type OrderDetailsDto } from '@fena/shared';
import { pino } from 'pino';
import supertest from 'supertest';
import { afterAll, beforeEach, expect } from 'vitest';
import { createApp } from '../../src/app';
import type { AppDeps } from '../../src/deps';

export const TTL_SECONDS = 600;
export const START = '2026-12-06T10:00:00.000Z';

export interface TestApi {
  pool: Pool;
  clock: TestClock;
  deps: AppDeps;
  http: () => supertest.Agent;
  seed: (data: Partial<SeedData>) => Promise<void>;
  /** POST /api/orders that must succeed; returns the created order. */
  createOrder: (body: object) => Promise<OrderDetailsDto>;
}

export function appWith(pool: Pool, clock: TestClock, config: Partial<AppDeps['config']> = {}) {
  const deps: AppDeps = {
    pool,
    clock: clock.read,
    config: { orderPaymentTtlSeconds: TTL_SECONDS, vatRatesBp: DEFAULT_VAT_RATES_BP, ...config },
    logger: pino({ level: 'silent' }),
  };
  return { deps, app: createApp(deps) };
}

/** One pool and app per test file; the database is emptied and the clock reset before each test. */
export function useTestApi(): TestApi {
  const pool = createPool(testDatabaseUrl(), { max: 10 });
  const clock = new TestClock(START);
  const { deps, app } = appWith(pool, clock);
  const http = () => supertest.agent(app);

  beforeEach(async () => {
    await resetDatabase(pool);
    clock.set(START);
  });
  afterAll(async () => {
    await pool.end();
  });

  return {
    pool,
    clock,
    deps,
    http,
    seed: async (data) => {
      await loadSeedData(pool, { customers: data.customers ?? [], products: data.products ?? [] });
    },
    createOrder: async (body) => {
      const response = await http().post('/api/orders').send(body);
      expect(response.status, JSON.stringify(response.body)).toBe(201);
      return (response.body as { order: OrderDetailsDto }).order;
    },
  };
}

export async function scalar<T>(pool: Pool, sql: string, params: unknown[] = []): Promise<T> {
  const result = await pool.query<{ value: T }>(sql, params);
  const row = result.rows[0];
  if (row === undefined) throw new Error(`No row for: ${sql}`);
  return row.value;
}

export const stockOf = (pool: Pool, productId: string) =>
  scalar<number>(pool, 'SELECT in_stock AS value FROM products WHERE id = $1', [productId]);

export const couponStateOf = (pool: Pool, customerId: string, code: string) =>
  scalar<string>(
    pool,
    'SELECT state AS value FROM coupons WHERE customer_id = $1 AND lower(code) = lower($2)',
    [customerId, code],
  );

export const countersOf = (pool: Pool, customerId: string) =>
  scalar<{ completed: number; abandoned: number }>(
    pool,
    `SELECT json_build_object('completed', completed_orders_count,
                              'abandoned', abandoned_orders_count) AS value
       FROM customers WHERE id = $1`,
    [customerId],
  );

export const countRows = (pool: Pool, table: string, where = 'true', params: unknown[] = []) =>
  scalar<number>(pool, `SELECT count(*)::int AS value FROM ${table} WHERE ${where}`, params);

export const statusesOf = (pool: Pool, orderId: string) =>
  scalar<{ payment: string; order: string }>(
    pool,
    `SELECT json_build_object('payment', payment_status, 'order', order_status) AS value
       FROM orders WHERE id = $1`,
    [orderId],
  );

/** A random UUID that names no order. */
export const UNKNOWN_ORDER_ID = '7d6f1c64-3c1f-4a59-9a7e-2b1f4c0f9e11';
