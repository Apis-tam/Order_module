import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config';

const required = { DATABASE_URL: 'postgres://localhost/fena' };

describe('loadConfig', () => {
  it('AC-8-1 applies the defaults: TTL 600 s, port 3000, GB 2000 bp, IE 2300 bp', () => {
    expect(loadConfig(required)).toEqual({
      databaseUrl: 'postgres://localhost/fena',
      port: 3000,
      logLevel: 'info',
      orderPaymentTtlSeconds: 600,
      vatRatesBp: { GB: 2000, IE: 2300 },
    });
  });

  it('AC-8-2 reads ORDER_PAYMENT_TTL_SECONDS and the VAT overrides', () => {
    const config = loadConfig({
      ...required,
      ORDER_PAYMENT_TTL_SECONDS: '30',
      VAT_RATE_GB_BP: '2100',
    });
    expect(config.orderPaymentTtlSeconds).toBe(30);
    expect(config.vatRatesBp).toEqual({ GB: 2100, IE: 2300 });
  });

  it('fails at startup with every problem listed', () => {
    expect(() => loadConfig({ ORDER_PAYMENT_TTL_SECONDS: '-5', PORT: 'abc' })).toThrow(
      /DATABASE_URL[\s\S]*PORT|PORT[\s\S]*DATABASE_URL/,
    );
  });
});
