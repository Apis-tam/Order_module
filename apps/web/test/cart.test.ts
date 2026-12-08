import { describe, expect, it } from 'vitest';
import {
  cartReducer,
  loadCart,
  saveCart,
  toOrderRequest,
  type Cart,
  type CartStorage,
} from '../src/cart/cart';

const add = (cart: Cart, productId: string) => cartReducer(cart, { type: 'add', productId });

function memoryStorage(initial: Record<string, string> = {}): CartStorage {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
  };
}

describe('cart (OQ-2)', () => {
  it('AC-1-12 adding a product that is already in the cart increases its quantity; no second line', () => {
    const cart = add(add(add([], 'desk'), 'hub'), 'desk');
    expect(cart).toEqual([
      { productId: 'desk', quantity: '2' },
      { productId: 'hub', quantity: '1' },
    ]);
  });

  it('AC-1-12 adding to a line whose quantity is being edited (blank) starts again at 1', () => {
    const edited = cartReducer(add([], 'desk'), {
      type: 'setQuantity',
      productId: 'desk',
      quantity: '',
    });
    expect(add(edited, 'desk')).toEqual([{ productId: 'desk', quantity: '1' }]);
  });

  it('removes a line and clears the cart', () => {
    const cart = add(add([], 'desk'), 'hub');
    expect(cartReducer(cart, { type: 'remove', productId: 'desk' })).toEqual([
      { productId: 'hub', quantity: '1' },
    ]);
    expect(cartReducer(cart, { type: 'clear' })).toEqual([]);
  });

  it('AC-1-12 a stored cart with a repeated product is loaded as one line (first one wins)', () => {
    const storage = memoryStorage({
      'fena.cart.v1': JSON.stringify([
        { productId: 'desk', quantity: '2' },
        { productId: 'desk', quantity: '5' },
      ]),
    });
    expect(loadCart(storage)).toEqual([{ productId: 'desk', quantity: '2' }]);
  });

  it('starts empty when storage is missing, unreadable or holds something else', () => {
    expect(loadCart(undefined)).toEqual([]);
    expect(loadCart(memoryStorage({ 'fena.cart.v1': '{not json' }))).toEqual([]);
    expect(loadCart(memoryStorage({ 'fena.cart.v1': '{"a":1}' }))).toEqual([]);
    const throwing: CartStorage = {
      getItem: () => {
        throw new Error('SecurityError');
      },
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
    };
    expect(loadCart(throwing)).toEqual([]);
    expect(() => {
      saveCart(throwing, [{ productId: 'desk', quantity: '1' }]);
    }).not.toThrow();
  });

  it('saves the cart so that it survives a reload', () => {
    const storage = memoryStorage();
    saveCart(storage, [{ productId: 'desk', quantity: '3' }]);
    expect(loadCart(storage)).toEqual([{ productId: 'desk', quantity: '3' }]);
  });
});

describe('order request validation before submit (AC-1-13)', () => {
  it('builds the request the API expects: trimmed lower-case email, integer quantities, blank coupon = none', () => {
    const result = toOrderRequest(
      [{ productId: 'desk', quantity: '2' }],
      ' Anna@Example.com ',
      ' ',
    );
    expect(result).toEqual({
      ok: true,
      request: {
        email: 'anna@example.com',
        items: [{ productId: 'desk', quantity: 2 }],
        couponCode: null,
        deliveryCountry: null,
        currency: null,
      },
    });
  });

  it('A1 A2 sends the chosen delivery country and currency', () => {
    const result = toOrderRequest([{ productId: 'desk', quantity: '1' }], 'anna@example.com', '', {
      currency: 'EUR',
      deliveryCountry: 'IE',
    });
    expect(result.ok && [result.request.deliveryCountry, result.request.currency]).toEqual([
      'IE',
      'EUR',
    ]);
  });

  const desk = {
    id: 'desk',
    inStock: 2,
    allowSellingWhenOutOfStock: false,
    priceList: { gbpMinor: 100, eurMinor: null },
  };
  const choice = { currency: 'GBP', deliveryCountry: 'GB' } as const;

  it.each([
    ['3', choice, 'Only 2 in stock.'],
    [
      '1',
      { ...choice, currency: 'EUR' } as const,
      'Not sold in EUR. Remove it or switch the currency.',
    ],
  ])('A3 A1 quantity %s blocks the line it belongs to', (quantity, picked, message) => {
    const result = toOrderRequest(
      [{ productId: 'desk', quantity }],
      'anna@example.com',
      '',
      picked,
      [desk],
    );
    expect(result).toEqual({ ok: false, errors: [{ field: 'items', productId: 'desk', message }] });
  });

  it('A3 a product sold while out of stock has no limit; an exhausted one asks to be removed', () => {
    const preorder = { ...desk, inStock: 0, allowSellingWhenOutOfStock: true };
    expect(
      toOrderRequest([{ productId: 'desk', quantity: '9' }], 'anna@example.com', '', choice, [
        preorder,
      ]).ok,
    ).toBe(true);
    const gone = { ...desk, inStock: 0 };
    expect(
      toOrderRequest([{ productId: 'desk', quantity: '1' }], 'anna@example.com', '', choice, [
        gone,
      ]),
    ).toEqual({
      ok: false,
      errors: [
        { field: 'items', productId: 'desk', message: 'Out of stock. Remove it from the cart.' },
      ],
    });
  });

  it.each(['0', '-1', '1.5', '', 'abc', '1001'])(
    'AC-1-13 quantity %j is rejected on the line it belongs to',
    (quantity) => {
      const result = toOrderRequest(
        [
          { productId: 'desk', quantity: '1' },
          { productId: 'hub', quantity },
        ],
        'anna@example.com',
        '',
      );
      expect(result).toEqual({
        ok: false,
        errors: [
          {
            field: 'items',
            productId: 'hub',
            message: 'Quantity must be a whole number from 1 to 1000.',
          },
        ],
      });
    },
  );

  it('AC-1-13 a cart with two lines for the same product is rejected', () => {
    const duplicated: Cart = [
      { productId: 'desk', quantity: '1' },
      { productId: 'desk', quantity: '2' },
    ];
    const result = toOrderRequest(duplicated, 'anna@example.com', '');
    expect(result).toEqual({
      ok: false,
      errors: [
        {
          field: 'items',
          productId: 'desk',
          message: 'This product appears more than once. Use one line per product.',
        },
      ],
    });
  });

  it('AC-1-13 AC-2-2 an empty cart and a missing or invalid email are reported per field', () => {
    expect(toOrderRequest([], 'not-an-email', '')).toEqual({
      ok: false,
      errors: [
        { field: 'email', message: 'Enter a valid email address.' },
        { field: 'items', message: 'Add between 1 and 100 products to the cart.' },
      ],
    });
  });
});
