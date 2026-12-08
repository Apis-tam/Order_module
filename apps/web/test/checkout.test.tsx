import type { QuoteDto } from '@fena/shared';
import { fireEvent, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { QUANTITY_MESSAGE } from '../src/domain/error-messages';
import {
  DESK,
  errorResponse,
  fakeApi,
  ORDER_ID,
  orderDetails,
  sent,
  type ApiCall,
  type FakeResponse,
} from './fixtures';
import { renderApp, savedCart, settle } from './render';

const OQ1_REASON = 'Coupon TECH20 applies only to electronics products, and this order has none.';

/** Serves the catalogue; every other call is answered by `handler`. */
function serve(handler: (call: ApiCall) => FakeResponse) {
  return fakeApi((call) =>
    call.path === '/api/products' ? { status: 200, body: { products: [DESK] } } : handler(call),
  );
}

async function openCheckoutWithDesk(quantity = '2') {
  savedCart([{ productId: DESK.id, quantity }]);
  renderApp('/checkout');
  return screen.findByRole('spinbutton', { name: 'Quantity of Oak desk' });
}

const emailInput = () => screen.getByLabelText('Email');
const couponInput = () => screen.getByLabelText('Coupon code (optional)');
const type = (input: HTMLElement, value: string) => {
  fireEvent.change(input, { target: { value } });
};

/** The text of the message an input points to with aria-describedby. */
function describedText(input: HTMLElement): string | null {
  const id = input.getAttribute('aria-describedby');
  return id === null ? null : (document.getElementById(id)?.textContent ?? null);
}

describe('checkout (BR-1, BR-2, BR-3, BR-6)', () => {
  it('AC-1-13 a quantity below 1 blocks submission: message on the line, nothing sent', async () => {
    const calls = serve(() => ({ status: 500 }));
    const quantity = await openCheckoutWithDesk();
    type(quantity, '0');
    type(emailInput(), 'anna@example.com');

    fireEvent.click(screen.getByRole('button', { name: 'Place order' }));
    fireEvent.click(screen.getByRole('button', { name: 'Review price' }));
    await settle();

    expect(quantity.getAttribute('aria-invalid')).toBe('true');
    expect(describedText(quantity)).toBe(QUANTITY_MESSAGE);
    expect(sent(calls, 'POST')).toEqual([]);
  });

  it('AC-1-13 AC-2-2 a missing email blocks submission with a message next to the field', async () => {
    const calls = serve(() => ({ status: 500 }));
    await openCheckoutWithDesk();
    fireEvent.click(screen.getByRole('button', { name: 'Place order' }));
    await settle();
    expect(describedText(emailInput())).toBe('Enter a valid email address.');
    expect(sent(calls, 'POST')).toEqual([]);

    // The message follows the input: fixing the email removes it.
    type(emailInput(), 'anna@example.com');
    expect(emailInput().getAttribute('aria-invalid')).toBeNull();
  });

  it('AC-3-13 the API reason for a category coupon without eligible items is shown next to the coupon; cart and email stay', async () => {
    const calls = serve(() =>
      errorResponse(422, 'COUPON_NOT_APPLICABLE', OQ1_REASON, {
        couponCode: 'TECH20',
        couponCategory: 'electronics',
      }),
    );
    const quantity = await openCheckoutWithDesk();
    type(emailInput(), 'Anna@Example.com');
    type(couponInput(), 'TECH20');

    fireEvent.click(screen.getByRole('button', { name: 'Place order' }));

    await screen.findByText(OQ1_REASON);
    expect(couponInput().getAttribute('aria-invalid')).toBe('true');
    expect(describedText(couponInput())).toBe(OQ1_REASON);
    expect(emailInput()).toHaveProperty('value', 'Anna@Example.com');
    expect(couponInput()).toHaveProperty('value', 'TECH20');
    expect(quantity).toHaveProperty('value', '2');
    expect(sent(calls, 'POST')).toEqual([
      {
        method: 'POST',
        path: '/api/orders',
        body: {
          email: 'anna@example.com',
          items: [{ productId: DESK.id, quantity: 2 }],
          couponCode: 'TECH20',
          deliveryCountry: 'GB',
          currency: 'GBP',
        },
      },
    ]);
  });

  it('AC-2-1 an unknown email is reported next to the email field', async () => {
    serve(() => errorResponse(404, 'CUSTOMER_NOT_FOUND', 'No customer has this email address.'));
    await openCheckoutWithDesk();
    type(emailInput(), 'nobody@example.com');
    fireEvent.click(screen.getByRole('button', { name: 'Review price' }));
    await screen.findByText('No customer has this email address.');
    expect(describedText(emailInput())).toBe('No customer has this email address.');
  });

  it('A3 more than the stock is blocked on the cart line before anything is sent', async () => {
    const calls = serve(() => ({ status: 500 }));
    const quantity = await openCheckoutWithDesk('30');
    expect(quantity.getAttribute('max')).toBe('25');
    type(emailInput(), 'anna@example.com');
    fireEvent.click(screen.getByRole('button', { name: 'Place order' }));
    await settle();
    expect(describedText(quantity)).toBe('Only 25 in stock.');
    expect(sent(calls, 'POST')).toEqual([]);
  });

  it('AC-1-7 a stock conflict from the API (stock sold meanwhile) is shown on the cart line it names', async () => {
    serve(() =>
      errorResponse(409, 'INSUFFICIENT_STOCK', 'Not enough stock for Oak desk.', {
        productId: DESK.id,
      }),
    );
    const quantity = await openCheckoutWithDesk('20');
    type(emailInput(), 'anna@example.com');
    fireEvent.click(screen.getByRole('button', { name: 'Place order' }));
    await screen.findByText('Not enough stock for Oak desk.');
    expect(describedText(quantity)).toBe('Not enough stock for Oak desk.');
  });

  it('BR-6 OQ-5 "Review price" shows lines, discount, VAT and total in the customer currency', async () => {
    const order = orderDetails();
    const quote: QuoteDto = {
      currency: order.currency,
      deliveryCountry: order.deliveryCountry,
      vatRateBp: order.vatRateBp,
      coupon: order.coupon,
      lines: order.lines,
      totals: order.totals,
    };
    const calls = serve(() => ({ status: 200, body: { quote } }));
    await openCheckoutWithDesk();
    type(emailInput(), 'anna@example.com');

    fireEvent.click(screen.getByRole('button', { name: 'Review price' }));

    await screen.findByRole('heading', { name: 'Price review' });
    expect(screen.getByTestId('total-payable').textContent).toBe('£311.88');
    expect(screen.getByTestId('vat-total').textContent).toBe('£51.98');
    screen.getByText('VAT (20%)');
    expect(sent(calls, 'POST').map((c) => c.path)).toEqual(['/api/orders/quote']);

    // The review belongs to the request it was made for: editing the cart hides it.
    type(screen.getByRole('spinbutton', { name: 'Quantity of Oak desk' }), '3');
    expect(screen.queryByRole('heading', { name: 'Price review' })).toBeNull();
  });

  it('BR-4 BR-5 the delivery country dropdown offers GB and IE and re-prices the review', async () => {
    const order = orderDetails();
    const quoteFor = (deliveryCountry: 'GB' | 'IE'): QuoteDto => ({
      currency: order.currency,
      deliveryCountry,
      vatRateBp: deliveryCountry === 'GB' ? 2000 : 2300,
      coupon: null,
      lines: order.lines,
      totals: { ...order.totals, totalMinor: deliveryCountry === 'GB' ? 31188 : 31968 },
    });
    const calls = serve((call) => {
      const { deliveryCountry } = call.body as { deliveryCountry: 'GB' | 'IE' };
      return { status: 200, body: { quote: quoteFor(deliveryCountry) } };
    });
    await openCheckoutWithDesk();
    type(emailInput(), 'anna@example.com');
    const country = screen.getByRole('combobox', { name: 'Delivery country' });
    expect(
      within(country)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['United Kingdom (GB)', 'Ireland (IE)']);

    fireEvent.click(screen.getByRole('button', { name: 'Review price' }));
    await screen.findByText('VAT (20%)');
    fireEvent.change(country, { target: { value: 'IE' } });

    await screen.findByText('VAT (23%)');
    expect(screen.getByTestId('total-payable').textContent).toBe('£319.68');
    expect(
      sent(calls, 'POST').map((c) => (c.body as { deliveryCountry: string }).deliveryCountry),
    ).toEqual(['GB', 'IE']);
  });

  it('the order total is visible before any review and follows the review once it exists', async () => {
    const order = orderDetails();
    const quote: QuoteDto = {
      currency: 'GBP',
      deliveryCountry: 'GB',
      vatRateBp: 2000,
      coupon: { code: 'FURN15', discountPercentage: 15, category: 'furniture' },
      lines: order.lines,
      totals: { ...order.totals, discountTotalMinor: 3899, totalMinor: 26509 },
    };
    serve(() => ({ status: 200, body: { quote } }));
    await openCheckoutWithDesk();
    const total = () =>
      within(screen.getByRole('region', { name: 'Order total' })).getByTestId('cart-total');
    expect(total().textContent).toBe('£311.88');

    type(emailInput(), 'anna@example.com');
    type(couponInput(), 'FURN15');
    fireEvent.click(screen.getByRole('button', { name: 'Review price' }));
    await screen.findByRole('heading', { name: 'Price review' });
    expect(total().textContent).toBe('£265.09');
  });

  it('BR-1 "Place order" creates the order, empties the cart and opens the order page', async () => {
    const order = orderDetails();
    serve((call) =>
      call.method === 'POST' ? { status: 201, body: { order } } : { status: 200, body: { order } },
    );
    await openCheckoutWithDesk();
    type(emailInput(), 'anna@example.com');

    fireEvent.click(screen.getByRole('button', { name: 'Place order' }));

    await screen.findByRole('heading', { name: `Order ${ORDER_ID}` });
    expect(window.localStorage.getItem('fena.cart.v1')).toBe('[]');
    expect(screen.getByRole('link', { name: /Checkout/ }).textContent).toBe('Checkout');
  });
});
