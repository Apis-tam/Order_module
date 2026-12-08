import { describe, expect, it } from 'vitest';
import { applyBasisPoints, formatMoney, percentageToBasisPoints } from '../src/index';

describe('applyBasisPoints (round half-up, P1/P2)', () => {
  it.each([
    [25990, 1500, 3899], // 3898.5 -> exact .5 rounds up
    [22091, 2000, 4418], // 4418.2 -> down
    [4998, 2000, 1000], // 999.6 -> up
    [850, 2000, 170], // exact
    [1050, 2300, 242], // 241.5 -> up
    [1999, 2300, 460], // 459.77 -> up
    [3, 2000, 1], // 0.6 -> up
    [2, 2000, 0], // 0.4 -> down
    [0, 2300, 0],
    [1000, 10000, 1000],
  ])('%i x %i bp = %i', (amount, bp, expected) => {
    expect(applyBasisPoints(amount, bp)).toBe(expected);
  });

  it('stays exact for amounts whose product with the rate exceeds 2^53', () => {
    expect(applyBasisPoints(9_000_000_000_001, 2300)).toBe(2_070_000_000_000);
  });

  it.each([[-1], [1.5], [Number.NaN]])('rejects amount %s', (amount) => {
    expect(() => applyBasisPoints(amount, 2000)).toThrow(RangeError);
  });

  it.each([[-1], [10001], [0.5]])('rejects rate %s bp', (bp) => {
    expect(() => applyBasisPoints(100, bp)).toThrow(RangeError);
  });
});

describe('percentageToBasisPoints (P6)', () => {
  it.each([
    [15, 1500],
    [12.5, 1250],
    [0.01, 1],
    [33.33, 3333],
    [100, 10000],
  ])('%s%% = %i bp', (percentage, expected) => {
    expect(percentageToBasisPoints(percentage)).toBe(expected);
  });

  it.each([[0], [-5], [100.01], [12.345], [Number.NaN], [Number.POSITIVE_INFINITY]])(
    'rejects %s',
    (percentage) => {
      expect(() => percentageToBasisPoints(percentage)).toThrow(RangeError);
    },
  );
});

describe('formatMoney (minor units -> display string, no floating point)', () => {
  it.each([
    [33527, 'GBP', '£335.27'],
    [5, 'EUR', '€0.05'],
    [0, 'GBP', '£0.00'],
    [1200, 'EUR', '€12.00'],
    [123456789, 'GBP', '£1,234,567.89'],
  ] as const)('%i %s = %s', (amount, currency, expected) => {
    expect(formatMoney(amount, currency)).toBe(expected);
  });

  it.each([[-1], [1.5], [Number.NaN]])('rejects amount %s', (amount) => {
    expect(() => formatMoney(amount, 'GBP')).toThrow(RangeError);
  });
});
