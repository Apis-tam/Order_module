import { COUNTRIES, type Country, type CreateOrderRequest } from '@fena/shared';
import { useEffect, useId, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useCheckout, useProducts, type CheckoutStep } from '../api/queries';
import { toOrderRequest } from '../cart/cart';
import { useCart } from '../cart/CartContext';
import { CartEditor } from '../components/CartEditor';
import { CartTotal } from '../components/CartTotal';
import { PriceBreakdown } from '../components/PriceBreakdown';
import { TextField } from '../components/TextField';
import { describeError, type FormField, type UiError } from '../domain/error-messages';
import { formatRate } from '../domain/labels';
import { usePreferences } from '../preferences/PreferencesContext';
import { COUNTRY_NAME } from '../preferences/preferences';

const isCountry = (value: string): value is Country =>
  (COUNTRIES as readonly string[]).includes(value);

/** How long the price review waits after the last change before it is priced again. */
const REQUOTE_DELAY_MS = 300;

/** BR-4, BR-6 (as asked on 2026-12-08): the customer picks GB or IE; it sets the VAT rate. */
function DeliveryCountryField() {
  const id = useId();
  const { preferences, update } = usePreferences();
  return (
    <div className="field">
      <label htmlFor={id}>Delivery country</label>
      <select
        id={id}
        value={preferences.deliveryCountry}
        onChange={(event) => {
          if (isCountry(event.target.value)) update({ deliveryCountry: event.target.value });
        }}
      >
        {COUNTRIES.map((country) => (
          <option key={country} value={country}>
            {COUNTRY_NAME[country]} ({country})
          </option>
        ))}
      </select>
    </div>
  );
}

const sameRequest = (a: CreateOrderRequest, b: CreateOrderRequest) =>
  JSON.stringify(a) === JSON.stringify(b);

function messageFor(errors: readonly UiError[], field: FormField): string | undefined {
  const messages = errors
    .filter((error) => error.field === field && error.productId === undefined)
    .map((error) => error.message);
  return messages.length === 0 ? undefined : messages.join(' ');
}

/**
 * BR-1/2/3/6: email, optional coupon, price review and order creation. The request is validated
 * with the API's schema before it is sent (AC-1-13); API errors are shown next to the field or
 * cart line they concern, and the inputs are kept (AC-3-13).
 */
export function CheckoutPage() {
  const products = useProducts();
  const { cart, dispatch } = useCart();
  const navigate = useNavigate();
  const checkout = useCheckout();
  const { preferences } = usePreferences();
  const [email, setEmail] = useState('');
  const [couponCode, setCouponCode] = useState('');
  const [attempted, setAttempted] = useState(false);
  const [reviewing, setReviewing] = useState(false);

  const validation = toOrderRequest(cart, email, couponCode, preferences, products.data);
  const current = validation.ok ? validation.request : null;
  // A result belongs to the request it was made for: once the inputs change, it is not shown.
  const sent = checkout.variables?.request;
  const resultIsCurrent = current !== null && sent !== undefined && sameRequest(sent, current);

  const clientErrors = attempted && !validation.ok ? validation.errors : [];
  const serverErrors =
    resultIsCurrent && checkout.isError ? describeError(checkout.error, sent.items) : [];
  const errors = [...clientErrors, ...serverErrors];
  const formErrors = errors.filter((error) => error.field === undefined);
  const quote = resultIsCurrent && checkout.data?.kind === 'quote' ? checkout.data.quote : null;
  const hasAllowSellingWhenOutOfStock =
    products.data?.some(
      (product) =>
        product.allowSellingWhenOutOfStock && cart.some((line) => line.productId === product.id),
    ) ?? false;
  console.log('hasAllowSellingWhenOutOfStock', hasAllowSellingWhenOutOfStock);

  function submit(kind: CheckoutStep['kind']) {
    setAttempted(true);
    if (kind === 'quote') setReviewing(true);
    if (!validation.ok) return;
    checkout.mutate(
      { kind, request: validation.request },
      {
        onSuccess: (result) => {
          if (result.kind !== 'order') return;
          dispatch({ type: 'clear' });
          void navigate(`/orders/${result.order.id}`);
        },
      },
    );
  }

  // Once the price is shown, a change (delivery country, currency, cart) re-prices it, so the VAT
  // and the total follow the choice without another click.
  const requote = reviewing && current !== null && !resultIsCurrent && !checkout.isPending;
  const requoteKey = requote ? JSON.stringify(current) : null;
  useEffect(() => {
    if (requoteKey === null) return;
    const timer = setTimeout(() => {
      checkout.mutate({ kind: 'quote', request: JSON.parse(requoteKey) as CreateOrderRequest });
    }, REQUOTE_DELAY_MS);
    return () => {
      clearTimeout(timer);
    };
    // checkout.mutate is stable; the key carries every input of the request.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requoteKey]);

  return (
    <div className="checkout">
      <h1>Checkout</h1>
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          submit('order');
        }}
      >
        <section className="card" aria-labelledby="checkout-cart-heading">
          <h2 id="checkout-cart-heading">Cart</h2>
          <CartEditor products={products.data} errors={errors} />
          <CartTotal products={products.data} quote={quote} />
          {hasAllowSellingWhenOutOfStock && (
            <p className="stock-out">
              Your order contains an item that is out of stock. Delivery times may be subject to
              change.
            </p>
          )}
          {messageFor(errors, 'items') !== undefined && (
            <p className="field-error">{messageFor(errors, 'items')}</p>
          )}
          <p>
            <Link to="/">Add more products</Link>
          </p>
        </section>

        <section className="card" aria-labelledby="checkout-details-heading">
          <h2 id="checkout-details-heading">Your details</h2>
          <TextField
            label="Email"
            type="email"
            autoComplete="email"
            inputMode="email"
            value={email}
            onChange={setEmail}
            error={messageFor(errors, 'email')}
          />
          <TextField
            label="Coupon code (optional)"
            autoComplete="off"
            autoCapitalize="characters"
            value={couponCode}
            onChange={setCouponCode}
            error={messageFor(errors, 'couponCode')}
          />
        </section>

        <section className="card" aria-labelledby="checkout-delivery-heading">
          <h2 id="checkout-delivery-heading">Delivery and currency</h2>
          <DeliveryCountryField />
          <p className="muted">
            VAT of the delivery country is added to every product. You pay in {preferences.currency}
            ; change the currency at the top of the page.
          </p>
        </section>

        {formErrors.length > 0 && (
          <div role="alert" className="notice notice-error">
            {formErrors.map((error) => (
              <p key={error.message}>{error.message}</p>
            ))}
          </div>
        )}

        <div className="actions">
          <button
            type="button"
            className="button"
            disabled={checkout.isPending}
            onClick={() => {
              submit('quote');
            }}
          >
            Review price
          </button>
          <button type="submit" className="button button-primary" disabled={checkout.isPending}>
            Place order
          </button>
        </div>
        {checkout.isPending && (
          <p role="status" className="muted">
            Sending…
          </p>
        )}
      </form>

      {quote !== null && (
        <section className="card" aria-labelledby="quote-heading">
          <h2 id="quote-heading">Price review</h2>
          <p className="muted">
            Delivery to {COUNTRY_NAME[quote.deliveryCountry]} ({quote.deliveryCountry}): VAT{' '}
            {formatRate(quote.vatRateBp)}. Charged in {quote.currency}. Nothing is reserved until
            you place the order.
          </p>
          <PriceBreakdown pricing={quote} />
        </section>
      )}
    </div>
  );
}
