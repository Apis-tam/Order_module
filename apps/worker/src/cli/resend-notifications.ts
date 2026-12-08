import { createPool, databaseClock } from '@fena/db';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { loadWorkerConfig } from '../config';
import { requestNotificationResend } from '../email/resend';

// Usage: npm run notifications:resend [-- --id <notificationId>]
// Re-queues every confirmation email in status `failed`, or only the given one (NFR-18).
// The running worker sends them; this script only needs the database.
const { values } = parseArgs({ options: { id: { type: 'string' } } });
const id = values.id === undefined ? undefined : z.uuid().safeParse(values.id);
if (id?.success === false) {
  console.error(`--id must be a notification id (UUID), got "${values.id ?? ''}"`);
  process.exit(2);
}

const pool = createPool(loadWorkerConfig(process.env).databaseUrl);
try {
  const queued = await requestNotificationResend(pool, databaseClock, id?.data);
  if (queued.length === 0) {
    console.log(
      id === undefined
        ? 'No failed notifications.'
        : `Notification ${id.data} not found or not in status failed; nothing queued.`,
    );
    process.exitCode = id === undefined ? 0 : 1;
  } else {
    console.log(`Queued again (status pending): ${queued.join(', ')}`);
    console.log('The worker sends them; check notifications.status for the result.');
  }
} finally {
  await pool.end();
}
