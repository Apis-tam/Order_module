import type { Clock, Pool } from '@fena/db';
import type { Logger } from 'pino';
import type { ApiConfig } from './config';

/** Everything the API needs from outside; tests inject their own pool, clock and config. */
export interface AppDeps {
  pool: Pool;
  clock: Clock;
  config: Pick<ApiConfig, 'orderPaymentTtlSeconds' | 'vatRatesBp'>;
  logger: Logger;
}
