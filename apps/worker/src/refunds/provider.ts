import type { Currency } from '@fena/shared';
import { failsThisTime, type RandomSource } from '../simulated-failure';

export interface RefundRequest {
  /** Idempotency key: a real provider must use it, so a retried call never refunds twice. */
  refundId: string;
  orderId: string;
  amountMinor: number;
  currency: Currency;
}

/** Refunds the full amount or throws. No real provider is called (NFR-5). */
export type RefundProvider = (request: RefundRequest) => Promise<void>;

/** R8: each attempt fails with probability REFUND_FAILURE_RATE (default 0). */
export function simulatedRefundProvider(rate: number, random: RandomSource): RefundProvider {
  return () =>
    failsThisTime(rate, random)
      ? Promise.reject(new Error('Simulated refund provider failure (REFUND_FAILURE_RATE)'))
      : Promise.resolve();
}
