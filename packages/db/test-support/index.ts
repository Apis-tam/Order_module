// Helpers for integration tests only. Not exported from the package root.
import type { Clock } from '../src/clock';
import type { Pool } from '../src/pool';
import type { SeedCustomerInput, SeedProductInput } from '../src/seed';

const DEFAULT_TEST_DATABASE_URL = 'postgres://postgres:postgres@127.0.0.1:5432/fena_test';

/** The test database URL. Refuses a database whose name lacks "test": the tests truncate it. */
export function testDatabaseUrl(): string {
  const url = process.env.TEST_DATABASE_URL ?? DEFAULT_TEST_DATABASE_URL;
  const databaseName = new URL(url).pathname.replace(/^\//, '');
  if (!databaseName.includes('test')) {
    throw new Error(
      `Refusing to run tests against "${databaseName}": its name must contain "test"`,
    );
  }
  return url;
}

const TABLES = [
  'outbox_events',
  'notifications',
  'refunds',
  'payment_attempts',
  'order_items',
  'coupons',
  'orders',
  'products',
  'customers',
];

export async function resetDatabase(pool: Pool): Promise<void> {
  await pool.query(`TRUNCATE ${TABLES.join(', ')} RESTART IDENTITY CASCADE`);
}

/** A controllable clock: tests move time instead of waiting for it. */
export class TestClock {
  private current: Date;

  constructor(start: Date | string = '2026-12-06T10:00:00.000Z') {
    this.current = new Date(start);
  }

  readonly read: Clock = () => Promise.resolve(new Date(this.current));

  now(): Date {
    return new Date(this.current);
  }

  set(at: Date | string): void {
    this.current = new Date(at);
  }

  advanceSeconds(seconds: number): void {
    this.current = new Date(this.current.getTime() + seconds * 1000);
  }
}

/** A clock fixed at one instant. */
export function clockAt(at: Date | string): Clock {
  const instant = new Date(at);
  return () => Promise.resolve(new Date(instant));
}

let sequence = 0;

/** A §6-shaped customer with unique id and email; override what the test cares about. */
export function customerFixture(overrides: Partial<SeedCustomerInput> = {}): SeedCustomerInput {
  sequence += 1;
  return {
    id: `cust-${sequence}`,
    name: `Customer ${sequence}`,
    email: `customer${sequence}@example.com`,
    deliveryCountry: 'GB',
    orderCurrency: 'GBP',
    completedOrdersCount: 0,
    abandonedOrdersCount: 0,
    discountCoupons: [],
    ...overrides,
  };
}

/** A §6-shaped product with a unique id; override what the test cares about. */
export function productFixture(overrides: Partial<SeedProductInput> = {}): SeedProductInput {
  sequence += 1;
  return {
    id: `prod-${sequence}`,
    name: `Product ${sequence}`,
    shortDescription: 'Test product',
    inStock: 100,
    allowSellingWhenOutOfStock: false,
    category: null,
    priceList: { gbpMinor: 1000, eurMinor: 1200 },
    ...overrides,
  };
}
