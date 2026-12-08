import type { Queryable } from '@fena/db';
import type { ProductDto } from '@fena/shared';

/** BR-1, AC-1-1, OQ-12: the catalogue with ex-VAT prices in every currency (null = none). */
export async function listProducts(q: Queryable): Promise<ProductDto[]> {
  const result = await q.query<
    Omit<ProductDto, 'priceList'> & { gbpMinor: number | null; eurMinor: number | null }
  >(
    `SELECT id, name, short_description AS "shortDescription", category,
            in_stock AS "inStock",
            allow_selling_when_out_of_stock AS "allowSellingWhenOutOfStock",
            price_gbp_minor AS "gbpMinor", price_eur_minor AS "eurMinor"
       FROM products ORDER BY name, id`,
  );
  return result.rows.map(({ gbpMinor, eurMinor, ...product }) => ({
    ...product,
    priceList: { gbpMinor, eurMinor },
  }));
}
