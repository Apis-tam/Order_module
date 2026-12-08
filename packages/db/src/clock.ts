import { firstRow, type Queryable } from './pool';

/**
 * The source of "now". In production it is the database clock, so every API instance and the
 * worker share one clock (R1). Tests inject a fixed clock, so no test waits for real time.
 */
export type Clock = (q: Queryable) => Promise<Date>;

/** Transaction start time when called inside a transaction. */
export const databaseClock: Clock = async (q) => {
  const result = await q.query<{ now: Date }>('SELECT now() AS now');
  return firstRow(result).now;
};
