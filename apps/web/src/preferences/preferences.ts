import { COUNTRIES, CURRENCIES, type Country, type Currency } from '@fena/shared';
import { z } from 'zod';
import type { CartStorage } from '../cart/cart';

/**
 * The customer's choices that apply to the whole app (A1, A2 as changed on 2026-12-08): the
 * currency, picked in the header, and the delivery country, picked at checkout.
 */
export interface Preferences {
  readonly currency: Currency;
  readonly deliveryCountry: Country;
}

export const DEFAULT_PREFERENCES: Preferences = { currency: 'GBP', deliveryCountry: 'GB' };

export const COUNTRY_NAME: Readonly<Record<Country, string>> = {
  GB: 'United Kingdom',
  IE: 'Ireland',
};

const STORAGE_KEY = 'fena.preferences.v1';

const storedSchema = z.object({
  currency: z.enum(CURRENCIES).catch(DEFAULT_PREFERENCES.currency),
  deliveryCountry: z.enum(COUNTRIES).catch(DEFAULT_PREFERENCES.deliveryCountry),
});

/** Reads the saved choices; anything unreadable falls back to the defaults. */
export function loadPreferences(storage: CartStorage | undefined): Preferences {
  try {
    const raw = storage?.getItem(STORAGE_KEY);
    if (raw === null || raw === undefined) return DEFAULT_PREFERENCES;
    const parsed = storedSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : DEFAULT_PREFERENCES;
  } catch {
    return DEFAULT_PREFERENCES;
  }
}

export function savePreferences(storage: CartStorage | undefined, preferences: Preferences): void {
  try {
    storage?.setItem(STORAGE_KEY, JSON.stringify(preferences));
  } catch {
    // Storage is full or blocked: the choice still holds for this visit.
  }
}
