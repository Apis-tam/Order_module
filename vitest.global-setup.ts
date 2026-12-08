import { createPool, runMigrations } from '@fena/db';
import { testDatabaseUrl } from '@fena/db/test-support';

/** Brings the test database schema up to date once before the integration tests. */
export default async function setup(): Promise<void> {
  const pool = createPool(testDatabaseUrl());
  try {
    await runMigrations(pool);
  } finally {
    await pool.end();
  }
}
