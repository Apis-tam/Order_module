import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { COUNTRIES, CURRENCIES, PRODUCT_CATEGORIES, percentageToBasisPoints } from '@fena/shared';
import { z } from 'zod';
import { withTransaction, type Pool, type PoolClient } from './pool';

// Source data in the exact shape of PDF §6.1-6.2. Unknown extra fields are ignored, so the
// original Fena data can be loaded if it arrives (A14, OQ-11).

const categorySchema = z.enum(PRODUCT_CATEGORIES).nullable();

const discountPercentageSchema = z.number().transform((percentage, ctx) => {
  try {
    return percentageToBasisPoints(percentage);
  } catch (error) {
    ctx.addIssue({ code: 'custom', message: (error as Error).message });
    return z.NEVER;
  }
});

export const seedCouponSchema = z.object({
  code: z.string().trim().min(1),
  expired: z.boolean(),
  discountPercentage: discountPercentageSchema,
  category: categorySchema,
});

export const seedCustomerSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  email: z.email(),
  deliveryCountry: z.enum(COUNTRIES),
  orderCurrency: z.enum(CURRENCIES),
  completedOrdersCount: z.int().min(0),
  abandonedOrdersCount: z.int().min(0),
  discountCoupons: z.array(seedCouponSchema),
});

export const seedProductSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  shortDescription: z.string(),
  inStock: z.int(),
  allowSellingWhenOutOfStock: z.boolean(),
  category: categorySchema,
  priceList: z.object({
    gbpMinor: z.int().min(0).optional(),
    eurMinor: z.int().min(0).optional(),
  }),
});

/** §6-shaped input, before parsing (discountPercentage is a percentage). */
export type SeedCustomerInput = z.input<typeof seedCustomerSchema>;
export type SeedProductInput = z.input<typeof seedProductSchema>;

export interface SeedData {
  customers: unknown;
  products: unknown;
}

export interface SeedResult {
  customers: number;
  coupons: number;
  products: number;
}

export const SEED_DIR = fileURLToPath(new URL('../seed', import.meta.url));

async function insertCustomer(
  tx: PoolClient,
  customer: z.output<typeof seedCustomerSchema>,
): Promise<{ customers: number; coupons: number }> {
  const inserted = await tx.query(
    `INSERT INTO customers (id, name, email, delivery_country, order_currency,
                            completed_orders_count, abandoned_orders_count)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (id) DO NOTHING`,
    [
      customer.id,
      customer.name,
      customer.email,
      customer.deliveryCountry,
      customer.orderCurrency,
      customer.completedOrdersCount,
      customer.abandonedOrdersCount,
    ],
  );
  let coupons = 0;
  for (const coupon of customer.discountCoupons) {
    const result = await tx.query(
      `INSERT INTO coupons (customer_id, code, expired, discount_bp, category)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (customer_id, lower(code)) DO NOTHING`,
      [customer.id, coupon.code, coupon.expired, coupon.discountPercentage, coupon.category],
    );
    coupons += result.rowCount ?? 0;
  }
  return { customers: inserted.rowCount ?? 0, coupons };
}

async function insertProduct(
  tx: PoolClient,
  product: z.output<typeof seedProductSchema>,
): Promise<number> {
  const result = await tx.query(
    `INSERT INTO products (id, name, short_description, in_stock, allow_selling_when_out_of_stock,
                           category, price_gbp_minor, price_eur_minor)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (id) DO NOTHING`,
    [
      product.id,
      product.name,
      product.shortDescription,
      product.inStock,
      product.allowSellingWhenOutOfStock,
      product.category,
      product.priceList.gbpMinor ?? null,
      product.priceList.eurMinor ?? null,
    ],
  );
  return result.rowCount ?? 0;
}

/**
 * Validates §6-shaped data and inserts what is missing, in one transaction. Existing rows are
 * left as they are, so running it again changes nothing and never overwrites runtime state
 * (stock, counters, coupon reservations). Returns the number of rows inserted.
 */
export async function loadSeedData(pool: Pool, data: SeedData): Promise<SeedResult> {
  const customers = z.array(seedCustomerSchema).parse(data.customers);
  const products = z.array(seedProductSchema).parse(data.products);
  return withTransaction(pool, async (tx) => {
    const result: SeedResult = { customers: 0, coupons: 0, products: 0 };
    for (const customer of customers) {
      const inserted = await insertCustomer(tx, customer);
      result.customers += inserted.customers;
      result.coupons += inserted.coupons;
    }
    for (const product of products) {
      result.products += await insertProduct(tx, product);
    }
    return result;
  });
}

export async function readSeedFiles(
  customersPath: string,
  productsPath: string,
): Promise<SeedData> {
  const [customers, products] = await Promise.all([
    readFile(customersPath, 'utf8'),
    readFile(productsPath, 'utf8'),
  ]);
  return { customers: JSON.parse(customers) as unknown, products: JSON.parse(products) as unknown };
}
