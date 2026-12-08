import { DomainError } from './errors';

export const COUNTRIES = ['GB', 'IE'] as const;
export type Country = (typeof COUNTRIES)[number];

export const CURRENCIES = ['GBP', 'EUR'] as const;
export type Currency = (typeof CURRENCIES)[number];

export const PRODUCT_CATEGORIES = ['furniture', 'electronics'] as const;
/** null means "no category" (PDF §6.2). */
export type ProductCategory = (typeof PRODUCT_CATEGORIES)[number] | null;

/** Standard VAT rates in basis points (A8): gov.uk 20%, revenue.ie 23%, checked 2026-12-06. */
export const DEFAULT_VAT_RATES_BP: Readonly<Record<Country, number>> = { GB: 2000, IE: 2300 };

function isOneOf<T extends string>(values: readonly T[], value: string): value is T {
  return (values as readonly string[]).includes(value);
}

/** Customer data belongs to another module, so the Orders module checks it where it enters. */
export function parseCountry(value: string): Country {
  if (!isOneOf(COUNTRIES, value)) {
    throw new DomainError('UNSUPPORTED_DELIVERY_COUNTRY', undefined, { deliveryCountry: value });
  }
  return value;
}

export function parseCurrency(value: string): Currency {
  if (!isOneOf(CURRENCIES, value)) {
    throw new DomainError('UNSUPPORTED_CURRENCY', undefined, { orderCurrency: value });
  }
  return value;
}
