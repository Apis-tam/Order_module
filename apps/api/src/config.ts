import { DEFAULT_VAT_RATES_BP, type Country } from '@fena/shared';
import { z } from 'zod';

const basisPoints = z.coerce.number().int().min(0).max(10_000);

const envSchema = z.object({
  DATABASE_URL: z.string().min(1),
  PORT: z.coerce.number().int().min(1).max(65_535).default(3000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  ORDER_PAYMENT_TTL_SECONDS: z.coerce.number().int().positive().default(600),
  VAT_RATE_GB_BP: basisPoints.default(DEFAULT_VAT_RATES_BP.GB),
  VAT_RATE_IE_BP: basisPoints.default(DEFAULT_VAT_RATES_BP.IE),
});

export interface ApiConfig {
  databaseUrl: string;
  port: number;
  logLevel: z.infer<typeof envSchema>['LOG_LEVEL'];
  /** Payment window of a new order (R1). 600 s is the 10-minute business rule. */
  orderPaymentTtlSeconds: number;
  /** Standard VAT rates; copied into each new order (A8, P5). */
  vatRatesBp: Readonly<Record<Country, number>>;
}

/** Validates the environment once at startup; throws a readable error listing every problem. */
export function loadConfig(env: NodeJS.ProcessEnv): ApiConfig {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    throw new Error(`Invalid configuration:\n${z.prettifyError(parsed.error)}`);
  }
  const e = parsed.data;
  return {
    databaseUrl: e.DATABASE_URL,
    port: e.PORT,
    logLevel: e.LOG_LEVEL,
    orderPaymentTtlSeconds: e.ORDER_PAYMENT_TTL_SECONDS,
    vatRatesBp: { GB: e.VAT_RATE_GB_BP, IE: e.VAT_RATE_IE_BP },
  };
}
