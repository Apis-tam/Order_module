import { describe, expect, it } from 'vitest';
import { failsThisTime } from '../src/simulated-failure';

describe('failsThisTime (EMAIL_FAILURE_RATE, REFUND_FAILURE_RATE)', () => {
  it.each([
    [0, 0, false],
    [0, 0.999, false],
    [1, 0, true],
    [1, 0.999, true],
    [0.3, 0.29, true],
    [0.3, 0.3, false],
  ])('rate %s with random %s fails = %s', (rate, random, expected) => {
    expect(failsThisTime(rate, () => random)).toBe(expected);
  });
});
