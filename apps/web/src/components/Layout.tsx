import { CURRENCIES, type Currency } from '@fena/shared';
import { useId } from 'react';
import { Link, NavLink, Outlet } from 'react-router-dom';
import { useCart } from '../cart/CartContext';
import { usePreferences } from '../preferences/PreferencesContext';

const isCurrency = (value: string): value is Currency =>
  (CURRENCIES as readonly string[]).includes(value);

/** BR-5 (as asked on 2026-12-08): one currency for the whole app, chosen in the header. */
function CurrencySwitcher() {
  const id = useId();
  const { preferences, update } = usePreferences();
  return (
    <div className="header-select">
      <label htmlFor={id}>Currency</label>
      <select
        id={id}
        value={preferences.currency}
        onChange={(event) => {
          if (isCurrency(event.target.value)) update({ currency: event.target.value });
        }}
      >
        {CURRENCIES.map((currency) => (
          <option key={currency} value={currency}>
            {currency}
          </option>
        ))}
      </select>
    </div>
  );
}

export function Layout() {
  const { cart } = useCart();
  return (
    <>
      <header className="site-header">
        <div className="container header-inner">
          <Link to="/" className="brand">
            Fena Orders
          </Link>
          <nav aria-label="Main">
            <NavLink to="/" end>
              Catalogue
            </NavLink>
            <NavLink to="/checkout">
              {cart.length > 0 ? `Checkout (${cart.length})` : 'Checkout'}
            </NavLink>
            <NavLink to="/orders">My orders</NavLink>
          </nav>
          <CurrencySwitcher />
        </div>
      </header>
      <main className="container">
        <Outlet />
      </main>
    </>
  );
}
