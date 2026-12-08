import { z } from 'zod';

const rate = z.coerce.number().min(0).max(1);
const positiveInt = z.coerce.number().int().positive();

const envSchema = z.object({
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1).default('redis://127.0.0.1:6379'),
  // BullMQ key prefix; BullMQ forbids ':' in it.
  QUEUE_PREFIX: z
    .string()
    .regex(/^[A-Za-z0-9_-]+$/)
    .default('fena'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  SMTP_HOST: z.string().min(1).default('127.0.0.1'),
  SMTP_PORT: z.coerce.number().int().min(1).max(65_535).default(1025),
  EMAIL_FROM: z.string().min(1).default('Fena Orders <orders@fena.local>'),
  EMAIL_FAILURE_RATE: rate.default(0),
  REFUND_FAILURE_RATE: rate.default(0),
  EMAIL_MAX_ATTEMPTS: positiveInt.default(5),
  REFUND_MAX_ATTEMPTS: positiveInt.default(5),
  RETRY_BACKOFF_MS: positiveInt.default(1000),
  OUTBOX_POLL_INTERVAL_MS: positiveInt.default(1000),
  EXPIRY_SWEEP_INTERVAL_MS: positiveInt.default(60_000),
});

export interface WorkerConfig {
  databaseUrl: string;
  redisUrl: string;
  queuePrefix: string;
  logLevel: z.infer<typeof envSchema>['LOG_LEVEL'];
  smtp: { host: string; port: number; from: string };
  /** Probability (0..1) that a simulated email send fails (NFR-16). */
  emailFailureRate: number;
  /** Probability (0..1) that a simulated refund attempt fails (NFR-16, R8). */
  refundFailureRate: number;
  retry: { emailMaxAttempts: number; refundMaxAttempts: number; backoffMs: number };
  outboxPollIntervalMs: number;
  /** Upper bound of the expiry delay when the delayed job is lost (R6: 60 s). */
  expirySweepIntervalMs: number;
}

/** Validates the environment once at startup; throws a readable error listing every problem. */
export function loadWorkerConfig(env: NodeJS.ProcessEnv): WorkerConfig {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    throw new Error(`Invalid configuration:\n${z.prettifyError(parsed.error)}`);
  }
  const e = parsed.data;
  return {
    databaseUrl: e.DATABASE_URL,
    redisUrl: e.REDIS_URL,
    queuePrefix: e.QUEUE_PREFIX,
    logLevel: e.LOG_LEVEL,
    smtp: { host: e.SMTP_HOST, port: e.SMTP_PORT, from: e.EMAIL_FROM },
    emailFailureRate: e.EMAIL_FAILURE_RATE,
    refundFailureRate: e.REFUND_FAILURE_RATE,
    retry: {
      emailMaxAttempts: e.EMAIL_MAX_ATTEMPTS,
      refundMaxAttempts: e.REFUND_MAX_ATTEMPTS,
      backoffMs: e.RETRY_BACKOFF_MS,
    },
    outboxPollIntervalMs: e.OUTBOX_POLL_INTERVAL_MS,
    expirySweepIntervalMs: e.EXPIRY_SWEEP_INTERVAL_MS,
  };
}
