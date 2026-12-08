import {
  createContext,
  use,
  useEffect,
  useMemo,
  useReducer,
  type Dispatch,
  type ReactNode,
} from 'react';
import {
  cartReducer,
  loadCart,
  saveCart,
  type Cart,
  type CartAction,
  type CartStorage,
} from './cart';

interface CartContextValue {
  cart: Cart;
  dispatch: Dispatch<CartAction>;
}

const CartContext = createContext<CartContextValue | null>(null);

/** localStorage, or undefined where the browser blocks it; the cart then lives in memory only. */
export function browserStorage(): CartStorage | undefined {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

/** The cart is client state only (the server keeps nothing until an order is placed). */
export function CartProvider({
  storage,
  children,
}: {
  storage: CartStorage | undefined;
  children: ReactNode;
}) {
  const [cart, dispatch] = useReducer(cartReducer, storage, loadCart);
  useEffect(() => {
    saveCart(storage, cart);
  }, [storage, cart]);
  const value = useMemo(() => ({ cart, dispatch }), [cart]);
  return <CartContext value={value}>{children}</CartContext>;
}

export function useCart(): CartContextValue {
  const value = use(CartContext);
  if (value === null) throw new Error('useCart must be used inside CartProvider.');
  return value;
}
