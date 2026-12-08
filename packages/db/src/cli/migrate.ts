import { createPool } from '../pool';
import { runMigrations } from '../migrate';
import { requireEnv } from './env';

const pool = createPool(requireEnv('DATABASE_URL'));
try {
  const applied = await runMigrations(pool);
  console.log(
    applied.length === 0 ? 'Database is up to date.' : `Applied migrations: ${applied.join(', ')}`,
  );
} finally {
  await pool.end();
}
