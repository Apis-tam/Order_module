import { formatMoney, type ProductDto, type QuoteDto } from '@fena/shared';
import { useVatRates } from '../api/queries';
import { estimateCart } from '../cart/cart';
import { useCart } from '../cart/CartContext';
import { formatRate } from '../domain/labels';
import { usePreferences } from '../preferences/PreferencesContext';
import { COUNTRY_NAME } from '../preferences/preferences';

/**
 * The order total the customer sees while shopping (asked on 2026-12-08): ex-VAT subtotal, VAT
 * of the chosen delivery country and the total. Once a price review exists for the current
 * inputs, its figures (with the coupon) are shown instead.
 */
export function CartTotal({
  products,
  quote = null,
}: {
  products: readonly ProductDto[] | undefined;
  quote?: QuoteDto | null;
}) {
  const { cart } = useCart();
  const { preferences } = usePreferences();
  const vatRatesBp = useVatRates();
  if (cart.length === 0 || products === undefined) return null;

  const { currency, deliveryCountry } = quote ?? preferences;
  const vatRateBp = quote?.vatRateBp ?? vatRatesBp[deliveryCountry];
  const estimate = estimateCart(cart, products, currency, vatRateBp);
  const totals = quote?.totals ?? estimate.totals;
  const money = (minor: number) => formatMoney(minor, currency);
  return (
    <section className="cart-total" aria-label="Order total">
      <dl className="totals">
        <dt>Subtotal (ex VAT)</dt>
        <dd>{money(totals.subtotalMinor)}</dd>
        {totals.discountTotalMinor > 0 && (
          <>
            <dt>Discount</dt>
            <dd>−{money(totals.discountTotalMinor)}</dd>
          </>
        )}
        <dt>
          VAT {formatRate(vatRateBp)} ({COUNTRY_NAME[deliveryCountry]})
        </dt>
        <dd>{money(totals.vatTotalMinor)}</dd>
        <dt className="grand-total">Order total</dt>
        <dd className="grand-total" data-testid="cart-total">
          {money(totals.totalMinor)}
        </dd>
      </dl>
      {quote === null && (
        <p className="muted cart-total-note">
          {estimate.skippedLines > 0
            ? 'Lines with an invalid quantity or no price in this currency are not counted. '
            : ''}
          A coupon is applied when you review the price or place the order.
        </p>
      )}
    </section>
  );
}
