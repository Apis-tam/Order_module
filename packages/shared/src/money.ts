import type { Currency } from './domain';

/**
 * Money is an integer number of minor units (pence, cents). Rates are integer basis points
 * (1 bp = 0.01%). No binary floating point is used in pricing (NFR-15, P2).
 */

const BASIS_POINTS_PER_WHOLE = 10_000;

function assertMinorUnits(amountMinor: number): void {
  if (!Number.isSafeInteger(amountMinor) || amountMinor < 0) {
    throw new RangeError(`Amount must be a non-negative integer of minor units: ${amountMinor}`);
  }
}

function assertBasisPoints(basisPoints: number): void {
  if (!Number.isInteger(basisPoints) || basisPoints < 0 || basisPoints > BASIS_POINTS_PER_WHOLE) {
    throw new RangeError(`Rate must be an integer between 0 and 10000 bp: ${basisPoints}`);
  }
}

/**
 * round_half_up(amount × bp / 10000), computed exactly with BigInt (P1, P2).
 * Both inputs are non-negative, so half-up equals half away from zero.
 */
export function applyBasisPoints(amountMinor: number, basisPoints: number): number {
  assertMinorUnits(amountMinor);
  assertBasisPoints(basisPoints);
  const whole = BigInt(BASIS_POINTS_PER_WHOLE);
  const product = BigInt(amountMinor) * BigInt(basisPoints);
  return Number((product + whole / 2n) / whole);
}

/**
 * Converts a coupon's discountPercentage (0 < p ≤ 100, at most 2 decimal places, P6)
 * into integer basis points, so that pricing stays exact.
 */
export function percentageToBasisPoints(percentage: number): number {
  const scaled = percentage * 100;
  const basisPoints = Math.round(scaled);
  const hasAtMostTwoDecimals = Math.abs(scaled - basisPoints) < 1e-6;
  if (!hasAtMostTwoDecimals || basisPoints <= 0 || basisPoints > BASIS_POINTS_PER_WHOLE) {
    throw new RangeError(
      `discountPercentage must be > 0 and ≤ 100 with at most 2 decimals: ${percentage}`,
    );
  }
  return basisPoints;
}

export function basisPointsToPercentage(basisPoints: number): number {
  return basisPoints / 100;
}

const CURRENCY_SYMBOLS: Readonly<Record<Currency, string>> = { GBP: '£', EUR: '€' };
const MINOR_PER_MAJOR = 100;

/** 33527 GBP -> "£335.27". Integer arithmetic only, so the display never drifts from the amount. */
export function formatMoney(amountMinor: number, currency: Currency): string {
  assertMinorUnits(amountMinor);
  const fraction = amountMinor % MINOR_PER_MAJOR;
  const major = (amountMinor - fraction) / MINOR_PER_MAJOR;
  const grouped = major.toLocaleString('en-GB');
  return `${CURRENCY_SYMBOLS[currency]}${grouped}.${String(fraction).padStart(2, '0')}`;
}
