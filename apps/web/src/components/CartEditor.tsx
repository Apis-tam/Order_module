import { formatMoney, MAX_QUANTITY_PER_LINE, type ProductDto } from '@fena/shared';
import { useId } from 'react';
import type { CartLine } from '../cart/cart';
import { useCart } from '../cart/CartContext';
import type { UiError } from '../domain/error-messages';
import { priceIn, stockLimit } from '../domain/labels';
import { usePreferences } from '../preferences/PreferencesContext';

/** The highest quantity the input offers: the stock when it limits the order (A3). */
function maxQuantity(product: ProductDto | undefined): number {
  const limit = product === undefined ? null : stockLimit(product);
  return limit === null ? MAX_QUANTITY_PER_LINE : Math.min(limit, MAX_QUANTITY_PER_LINE);
}

function CartLineRow({
  line,
  product,
  errors,
}: {
  line: CartLine;
  product: ProductDto | undefined;
  errors: readonly UiError[];
}) {
  const { dispatch } = useCart();
  const { currency } = usePreferences().preferences;
  const name = product?.name ?? line.productId;
  const price = product === undefined ? null : priceIn(product, currency);
  const id = useId();
  const errorId = `${id}-error`;
  const message = errors.map((error) => error.message).join(' ');
  return (
    <li className="cart-line">
      <span className="cart-line-name">
        {name}
        {price !== null && (
          <span className="muted"> · {formatMoney(price, currency)} each, ex VAT</span>
        )}
      </span>
      <span className="cart-line-quantity">
        <label htmlFor={id}>Quantity</label>
        <input
          id={id}
          aria-label={`Quantity of ${name}`}
          type="number"
          inputMode="numeric"
          min={1}
          max={maxQuantity(product)}
          step={1}
          value={line.quantity}
          onChange={(event) => {
            dispatch({
              type: 'setQuantity',
              productId: line.productId,
              quantity: event.target.value,
            });
          }}
          aria-invalid={message === '' ? undefined : true}
          aria-describedby={message === '' ? undefined : errorId}
        />
      </span>
      <button
        type="button"
        className="button button-link"
        aria-label={`Remove ${name}`}
        onClick={() => {
          dispatch({ type: 'remove', productId: line.productId });
        }}
      >
        Remove
      </button>
      {message !== '' && (
        <p id={errorId} className="field-error cart-line-error">
          {message}
        </p>
      )}
    </li>
  );
}

/**
 * The cart lines with quantity inputs (one line per product, OQ-2). `errors` are placed on the
 * line whose productId they name.
 */
export function CartEditor({
  products,
  errors = [],
}: {
  products: readonly ProductDto[] | undefined;
  errors?: readonly UiError[];
}) {
  const { cart } = useCart();
  if (cart.length === 0) return <p className="muted">Your cart is empty.</p>;
  return (
    <ul className="cart-lines">
      {cart.map((line) => (
        <CartLineRow
          key={line.productId}
          line={line}
          product={products?.find((product) => product.id === line.productId)}
          errors={errors.filter((error) => error.productId === line.productId)}
        />
      ))}
    </ul>
  );
}
