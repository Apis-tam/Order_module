import { formatMoney, type Currency, type ProductDto } from '@fena/shared';
import { useId } from 'react';
import { Link } from 'react-router-dom';
import { useProducts } from '../api/queries';
import { quantityInCart } from '../cart/cart';
import { useCart } from '../cart/CartContext';
import { CartEditor } from '../components/CartEditor';
import { CartTotal } from '../components/CartTotal';
import { ErrorNotice, Loading } from '../components/Feedback';
import {
  addBlockedReason,
  canAddToCart,
  categoryLabel,
  priceIn,
  stockLabel,
} from '../domain/labels';
import { usePreferences } from '../preferences/PreferencesContext';

function ProductCard({
  product,
  currency,
  inCart,
  onAdd,
}: {
  product: ProductDto;
  currency: Currency;
  inCart: number;
  onAdd: () => void;
}) {
  const headingId = useId();
  const reasonId = useId();
  const inStock = canAddToCart(product);
  const price = priceIn(product, currency);
  const blocked = addBlockedReason(product, currency, inCart);
  // A3, A1: a product that cannot be ordered at all is shown greyed out; its stock line or price
  // already says why, so only "the cart holds all the stock" needs its own note.
  const unavailable = !inStock || price === null;
  const note = unavailable ? null : blocked;
  return (
    <article
      className={unavailable ? 'card product product-unavailable' : 'card product'}
      aria-labelledby={headingId}
      aria-disabled={unavailable ? true : undefined}
    >
      <h2 id={headingId} className="product-name">
        {product.name}
      </h2>
      <p className="tag">{categoryLabel(product.category)}</p>
      <p>{product.shortDescription}</p>
      <p className={inStock ? 'stock' : 'stock stock-out'}>{stockLabel(product)}</p>
      <p className="price" data-testid={`price-${currency}`}>
        {price === null ? `Not available in ${currency}` : formatMoney(price, currency)}
      </p>
      {note !== null && (
        <p id={reasonId} className="muted">
          {note}
        </p>
      )}
      <button
        type="button"
        className="button button-primary"
        disabled={blocked !== null}
        aria-describedby={note === null ? undefined : reasonId}
        onClick={onAdd}
        aria-label={`Add to cart: ${product.name}`}
      >
        Add to cart
      </button>
    </article>
  );
}

/**
 * BR-1, AC-1-1: the catalogue with ex-VAT prices in the currency chosen in the header (BR-5 as
 * asked on 2026-12-08) and the cart.
 */
export function CataloguePage() {
  const products = useProducts();
  const { dispatch, cart } = useCart();
  const { preferences } = usePreferences();
  return (
    <div className="catalogue-layout">
      <section aria-labelledby="catalogue-heading">
        <h1 id="catalogue-heading">Catalogue</h1>
        <p className="muted">
          Prices in {preferences.currency}, excluding VAT. VAT is added at checkout for the delivery
          country you choose.
        </p>
        {products.isPending && <Loading what="products" />}
        {products.isLoadingError && (
          <ErrorNotice
            error={products.error}
            onRetry={() => {
              void products.refetch();
            }}
          />
        )}
        {products.data !== undefined && (
          <ul className="product-grid">
            {products.data.map((product) => (
              <li key={product.id}>
                <ProductCard
                  product={product}
                  currency={preferences.currency}
                  inCart={quantityInCart(cart, product.id)}
                  onAdd={() => {
                    dispatch({ type: 'add', productId: product.id });
                  }}
                />
              </li>
            ))}
          </ul>
        )}
      </section>
      <aside className="card cart-panel" aria-labelledby="cart-heading">
        <h2 id="cart-heading">Cart</h2>
        <CartEditor products={products.data} />
        <CartTotal products={products.data} />
        {cart.length > 0 && (
          <Link className="button button-primary" to="/checkout">
            Go to checkout
          </Link>
        )}
      </aside>
    </div>
  );
}
