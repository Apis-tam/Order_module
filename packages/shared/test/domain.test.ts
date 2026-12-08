import { describe, expect, it } from 'vitest';
import { DEFAULT_VAT_RATES_BP, parseCountry, parseCurrency } from '../src/index';

describe('VAT rates (A8)', () => {
  it('AC-4-1 the standard GB rate is 2000 bp', () => {
    expect(DEFAULT_VAT_RATES_BP.GB).toBe(2000);
  });

  it('AC-4-2 the standard IE rate is 2300 bp', () => {
    expect(DEFAULT_VAT_RATES_BP.IE).toBe(2300);
  });
});

describe('parseCountry / parseCurrency (BR-4, A1)', () => {
  it.each(['GB', 'IE'])('accepts %s', (country) => {
    expect(parseCountry(country)).toBe(country);
  });

  it.each(['FR', 'gb', ''])('AC-4-3 rejects delivery country "%s"', (country) => {
    expect(() => parseCountry(country)).toThrow(
      expect.objectContaining({ code: 'UNSUPPORTED_DELIVERY_COUNTRY' }),
    );
  });

  it.each(['GBP', 'EUR'])('accepts %s', (currency) => {
    expect(parseCurrency(currency)).toBe(currency);
  });

  it('rejects an unsupported currency', () => {
    expect(() => parseCurrency('USD')).toThrow(
      expect.objectContaining({ code: 'UNSUPPORTED_CURRENCY' }),
    );
  });
});
