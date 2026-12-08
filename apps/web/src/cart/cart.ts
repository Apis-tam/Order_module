import {
  calculateOrder,
  createOrderRequestSchema,
  type OrderTotals,
  type CreateOrderRequest,
  type Currency,
  type ProductDto,
} from '@fena/shared';
import { z } from 'zod';
import { describeIssue, uniqueErrors, type UiError } from '../domain/error-messages';
import { priceIn, stockLimit } from '../domain/labels';
import type { Preferences } from '../preferences/preferences';

/**
 * A cart line. The quantity is the text the customer typed: an invalid value ("", "0", "1.5")
 * stays visible in the input and is reported on submit instead of being silently corrected.
 */
export interface CartLine {
  readonly productId: string;
  readonly quantity: string;
}

/** One line per product (OQ-2): every change goes through cartReducer, which keeps that rule. */
export type Cart = readonly CartLine[];

export type CartAction =
  | { type: 'add'; productId: string }
  | { type: 'setQuantity'; productId: string; quantity: string }
  | { type: 'remove'; productId: string }
  | { type: 'clear' };

function increment(quantity: string): string {
  const current = Number(quantity);
  return Number.isInteger(current) && current >= 1 ? String(current + 1) : '1';
}

const hasProduct = (cart: Cart, productId: string) =>
  cart.some((line) => line.productId === productId);

/** The quantity of a product in the cart; 0 when it is not there or the text is not a number. */
export function quantityInCart(cart: Cart, productId: string): number {
  const quantity = Number(cart.find((line) => line.productId === productId)?.quantity);
  return Number.isInteger(quantity) && quantity > 0 ? quantity : 0;
}

/** AC-1-12: adding a product that is already in the cart changes its quantity. */
export function cartReducer(cart: Cart, action: CartAction): Cart {
  switch (action.type) {
    case 'add':
      if (!hasProduct(cart, action.productId)) {
        return [...cart, { productId: action.productId, quantity: '1' }];
      }
      return cart.map((line) =>
        line.productId === action.productId
          ? { ...line, quantity: increment(line.quantity) }
          : line,
      );
    case 'setQuantity':
      return cart.map((line) =>
        line.productId === action.productId ? { ...line, quantity: action.quantity } : line,
      );
    case 'remove':
      return cart.filter((line) => line.productId !== action.productId);
    case 'clear':
      return [];
  }
}

/** The part of the Web Storage API the cart uses; undefined when storage is not available. */
export type CartStorage = Pick<Storage, 'getItem' | 'setItem'>;

const STORAGE_KEY = 'fena.cart.v1';

const storedCartSchema = z.array(z.object({ productId: z.string().min(1), quantity: z.string() }));

/**
 * Reads the saved cart. Storage is outside data: anything unreadable gives an empty cart, and a
 * repeated product keeps only its first line, so a second line for a product never appears.
 */
export function loadCart(storage: CartStorage | undefined): Cart {
  try {
    const raw = storage?.getItem(STORAGE_KEY);
    if (raw === null || raw === undefined) return [];
    const parsed = storedCartSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) return [];
    return parsed.data.reduce<Cart>(
      (cart, line) => (hasProduct(cart, line.productId) ? cart : [...cart, line]),
      [],
    );
  } catch {
    return [];
  }
}

export function saveCart(storage: CartStorage | undefined, cart: Cart): void {
  try {
    storage?.setItem(STORAGE_KEY, JSON.stringify(cart));
  } catch {
    // Storage is full or blocked (private mode): the cart still works in memory.
  }
}

/** Blank is "missing", not 0. */
function parseQuantity(text: string): number {
  return text.trim() === '' ? Number.NaN : Number(text);
}

export type OrderRequestResult =
  { ok: true; request: CreateOrderRequest } | { ok: false; errors: UiError[] };

type CatalogueProduct = Pick<
  ProductDto,
  'id' | 'inStock' | 'allowSellingWhenOutOfStock' | 'priceList'
>;

/** A1, A3: a cart line the catalogue says cannot be ordered, or null. */
function lineProblem(
  line: CartLine,
  product: CatalogueProduct | undefined,
  currency: Currency,
): string | null {
  if (product === undefined) return null; // unknown here: the API decides (AC-1-5)
  if (priceIn(product, currency) === null) {
    return `Not sold in ${currency}. Remove it or switch the currency.`;
  }
  const limit = stockLimit(product);
  const quantity = parseQuantity(line.quantity);
  if (limit === null || !Number.isInteger(quantity) || quantity <= limit) return null;
  return limit === 0 ? 'Out of stock. Remove it from the cart.' : `Only ${limit} in stock.`;
}

function catalogueErrors(
  cart: Cart,
  products: readonly CatalogueProduct[],
  currency: Currency,
): UiError[] {
  return cart.flatMap((line) => {
    const message = lineProblem(
      line,
      products.find((product) => product.id === line.productId),
      currency,
    );
    return message === null
      ? []
      : [{ field: 'items' as const, productId: line.productId, message }];
  });
}

/**
 * AC-1-13: validates the checkout with the API's own request schema before anything is sent,
 * plus what the loaded catalogue already tells (A1 price in the chosen currency, A3 stock).
 * The result is the exact request body, or the messages to show per field and cart line.
 */
export function toOrderRequest(
  cart: Cart,
  email: string,
  couponCode: string,
  choice?: Preferences,
  products: readonly CatalogueProduct[] = [],
): OrderRequestResult {
  const items = cart.map((line) => ({
    productId: line.productId,
    quantity: parseQuantity(line.quantity),
  }));
  const parsed = createOrderRequestSchema.safeParse({ email, items, couponCode, ...choice });
  const fromCatalogue =
    choice === undefined ? [] : catalogueErrors(cart, products, choice.currency);
  if (parsed.success && fromCatalogue.length === 0) return { ok: true, request: parsed.data };
  const fromSchema = parsed.success
    ? []
    : parsed.error.issues.map((issue) => describeIssue(issue.path, cart));
  return { ok: false, errors: uniqueErrors([...fromSchema, ...fromCatalogue]) };
}

/** The cart priced before checkout: lines that cannot be priced yet are counted, not guessed. */
export interface CartEstimate {
  totals: OrderTotals;
  /** Lines left out: unknown product, no price in the currency, or an invalid quantity. */
  skippedLines: number;
}

/**
 * The cart total shown on the catalogue and at checkout, with the same pricing function the API
 * uses (section 7, OQ-5) and the VAT of the chosen delivery country. No coupon: the API checks
 * a coupon against the customer, so its discount appears in the price review and the order.
 */
export function estimateCart(
  cart: Cart,
  products: readonly ProductDto[],
  currency: Currency,
  vatRateBp: number,
): CartEstimate {
  const lines = cart.flatMap((line) => {
    const product = products.find((candidate) => candidate.id === line.productId);
    const quantity = parseQuantity(line.quantity);
    if (product === undefined || priceIn(product, currency) === null) return [];
    if (!Number.isInteger(quantity) || quantity < 1) return [];
    return [{ product, quantity }];
  });
  const { totals } = calculateOrder({ currency, vatRateBp, coupon: null, lines });
  return { totals, skippedLines: cart.length - lines.length };
}
