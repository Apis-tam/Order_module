import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { SEED_DIR, seedCustomerSchema, seedProductSchema } from '../src/seed';

async function load() {
  const read = async (name: string) =>
    JSON.parse(await readFile(join(SEED_DIR, name), 'utf8')) as unknown;
  return {
    customers: z.array(seedCustomerSchema).parse(await read('customers.json')),
    products: z.array(seedProductSchema).parse(await read('products.json')),
  };
}

describe('seed files (A14 coverage table)', () => {
  it('are valid §6-shaped data', async () => {
    const { customers, products } = await load();
    expect(customers.length).toBeGreaterThan(0);
    expect(products.length).toBeGreaterThan(0);
  });

  it('have lowercase emails (OQ-3)', async () => {
    const { customers } = await load();
    for (const c of customers) expect(c.email).toBe(c.email.toLowerCase());
  });

  it('cover GB/GBP, IE/EUR and GB/EUR customers', async () => {
    const { customers } = await load();
    const pairs = customers.map((c) => `${c.deliveryCountry}/${c.orderCurrency}`);
    expect(pairs).toEqual(expect.arrayContaining(['GB/GBP', 'IE/EUR', 'GB/EUR']));
  });

  it('cover a customer without coupons and coupons of every kind', async () => {
    const { customers } = await load();
    expect(customers.some((c) => c.discountCoupons.length === 0)).toBe(true);
    const coupons = customers.flatMap((c) => c.discountCoupons);
    const active = coupons.filter((k) => !k.expired);
    expect(active.some((k) => k.category === null)).toBe(true);
    expect(active.some((k) => k.category === 'furniture')).toBe(true);
    expect(active.some((k) => k.category === 'electronics')).toBe(true);
    expect(coupons.some((k) => k.expired)).toBe(true);
  });

  it('cover two customers holding the same coupon code (N2)', async () => {
    const { customers } = await load();
    const holders = new Map<string, number>();
    for (const c of customers) {
      for (const k of c.discountCoupons) {
        const code = k.code.toLowerCase();
        holders.set(code, (holders.get(code) ?? 0) + 1);
      }
    }
    expect([...holders.values()].some((count) => count >= 2)).toBe(true);
  });

  it('cover products of each category', async () => {
    const { products } = await load();
    const categories = new Set(products.map((p) => p.category));
    expect(categories).toEqual(new Set(['furniture', 'electronics', null]));
  });

  // OQ-15: every product is sold for delivery to every country, in both currencies.
  // Single-currency products (AC-1-11) are covered by test fixtures only.
  it('price every product in GBP and EUR', async () => {
    const { products } = await load();
    for (const p of products) {
      expect([p.id, p.priceList.gbpMinor, p.priceList.eurMinor]).toEqual([
        p.id,
        expect.any(Number),
        expect.any(Number),
      ]);
    }
  });

  it('cover low stock without overselling and zero stock with overselling allowed', async () => {
    const { products } = await load();
    expect(
      products.some((p) => !p.allowSellingWhenOutOfStock && p.inStock > 0 && p.inStock <= 2),
    ).toBe(true);
    expect(products.some((p) => p.allowSellingWhenOutOfStock && p.inStock === 0)).toBe(true);
  });
});
