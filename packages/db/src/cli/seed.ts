import { join } from 'node:path';
import { createPool } from '../pool';
import { loadSeedData, readSeedFiles, SEED_DIR } from '../seed';
import { requireEnv } from './env';

// Usage: npm run db:seed [-- <customers.json> <products.json>]
// Without arguments it loads packages/db/seed/customers.json and products.json.
const [
  customersPath = join(SEED_DIR, 'customers.json'),
  productsPath = join(SEED_DIR, 'products.json'),
] = process.argv.slice(2);

const pool = createPool(requireEnv('DATABASE_URL'));
try {
  const inserted = await loadSeedData(pool, await readSeedFiles(customersPath, productsPath));
  console.log(
    `Seed loaded: ${inserted.customers} customers, ${inserted.coupons} coupons, ` +
      `${inserted.products} products inserted (existing rows are kept).`,
  );
} finally {
  await pool.end();
}
