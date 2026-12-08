import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createPool, loadSeedData, readSeedFiles, runMigrations, SEED_DIR } from '../../src/index';
import { customerFixture, resetDatabase, testDatabaseUrl } from '../../test-support/index';

const pool = createPool(testDatabaseUrl());

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await resetDatabase(pool);
});

async function count(table: string): Promise<number> {
  const result = await pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`);
  return result.rows[0]?.n ?? -1;
}

describe('runMigrations', () => {
  it('is idempotent: a second run applies nothing', async () => {
    await runMigrations(pool);
    expect(await runMigrations(pool)).toEqual([]);
    expect(await count('schema_migrations')).toBeGreaterThan(0);
  });
});

describe('loadSeedData', () => {
  it('loads the bundled §6 seed files', async () => {
    const data = await readSeedFiles(
      join(SEED_DIR, 'customers.json'),
      join(SEED_DIR, 'products.json'),
    );
    const result = await loadSeedData(pool, data);
    expect(result).toEqual({ customers: 3, coupons: 6, products: 7 });
  });

  it('is idempotent and keeps runtime state on a second run', async () => {
    const data = await readSeedFiles(
      join(SEED_DIR, 'customers.json'),
      join(SEED_DIR, 'products.json'),
    );
    await loadSeedData(pool, data);
    await pool.query(`UPDATE products SET in_stock = 1 WHERE id = 'prod-oak-desk'`);

    expect(await loadSeedData(pool, data)).toEqual({ customers: 0, coupons: 0, products: 0 });
    expect(await count('customers')).toBe(3);
    const stock = await pool.query<{ inStock: number }>(
      `SELECT in_stock AS "inStock" FROM products WHERE id = 'prod-oak-desk'`,
    );
    expect(stock.rows[0]?.inStock).toBe(1);
  });

  it('stores discountPercentage as basis points', async () => {
    await loadSeedData(pool, {
      customers: [
        customerFixture({
          id: 'c1',
          discountCoupons: [
            { code: 'HALF', expired: false, discountPercentage: 12.5, category: null },
          ],
        }),
      ],
      products: [],
    });
    const result = await pool.query<{ bp: number }>('SELECT discount_bp AS bp FROM coupons');
    expect(result.rows[0]?.bp).toBe(1250);
  });

  it('rejects data that does not match the §6 shape and inserts nothing', async () => {
    const act = loadSeedData(pool, {
      customers: [customerFixture({ deliveryCountry: 'FR' as 'GB' })],
      products: [],
    });
    await expect(act).rejects.toThrow();
    expect(await count('customers')).toBe(0);
  });
});
