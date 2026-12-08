/** A source of uniformly distributed numbers in [0, 1); Math.random in production. */
export type RandomSource = () => number;

/**
 * Whether a simulated external call fails this time (EMAIL_FAILURE_RATE, REFUND_FAILURE_RATE).
 * Rate 0 never fails and rate 1 always fails. Tests inject the random source.
 */
export function failsThisTime(rate: number, random: RandomSource): boolean {
  return random() < rate;
}
