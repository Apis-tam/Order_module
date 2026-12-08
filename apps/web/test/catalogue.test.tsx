import { fireEvent, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ADAPTER, DESK, fakeApi, MONITOR, SOLD_OUT } from './fixtures';
import { renderApp } from './render';

function serveCatalogue() {
  return fakeApi(() => ({ status: 200, body: { products: [DESK, ADAPTER, MONITOR, SOLD_OUT] } }));
}

describe('catalogue and cart (BR-1)', () => {
  it('AC-1-1 shows name, description, category, stock and the ex-VAT price in the chosen currency', async () => {
    serveCatalogue();
    renderApp('/');

    const adapter = within(await screen.findByRole('article', { name: 'UK plug adapter' }));
    adapter.getByText('Sold in GBP only.');
    adapter.getByText('Electronics');
    adapter.getByText('Only 2 left');
    expect(adapter.getByTestId('price-GBP').textContent).toBe('£12.99');
    expect(adapter.queryByTestId('price-EUR')).toBeNull();

    const monitor = within(screen.getByRole('article', { name: '4K monitor' }));
    monitor.getByText('Out of stock, can still be ordered');
    expect(monitor.getByRole('button', { name: 'Add to cart: 4K monitor' })).toHaveProperty(
      'disabled',
      false,
    );
  });

  it('A3 a product without stock is greyed out and cannot be added', async () => {
    serveCatalogue();
    renderApp('/');
    const card = await screen.findByRole('article', { name: 'Sold-out lamp' });
    expect(card.getAttribute('aria-disabled')).toBe('true');
    expect(card.className).toContain('product-unavailable');
    within(card).getAllByText('Out of stock');
    expect(within(card).getByRole('button', { name: 'Add to cart: Sold-out lamp' })).toHaveProperty(
      'disabled',
      true,
    );
  });

  it('A3 adding stops when the cart holds all the stock', async () => {
    serveCatalogue();
    renderApp('/');
    const add = await screen.findByRole('button', { name: 'Add to cart: UK plug adapter' });
    fireEvent.click(add);
    fireEvent.click(add);
    expect(add).toHaveProperty('disabled', true);
    screen.getByText('All 2 in stock are in your cart');
    expect(screen.getByRole('spinbutton', { name: 'Quantity of UK plug adapter' })).toHaveProperty(
      'value',
      '2',
    );
  });

  it('the cart shows the order total with the VAT of the chosen delivery country', async () => {
    fakeApi(() => ({
      status: 200,
      body: { products: [DESK, ADAPTER, MONITOR, SOLD_OUT], vatRatesBp: { GB: 2000, IE: 2300 } },
    }));
    window.localStorage.setItem(
      'fena.preferences.v1',
      JSON.stringify({ currency: 'GBP', deliveryCountry: 'IE' }),
    );
    renderApp('/');
    const add = await screen.findByRole('button', { name: 'Add to cart: Oak desk' });
    fireEvent.click(add);
    fireEvent.click(add);
    // 2 × £129.95 = £259.90; VAT 23% = £59.78; total £319.68
    const total = within(screen.getByRole('region', { name: 'Order total' }));
    total.getByText('VAT 23% (Ireland)');
    expect(total.getByTestId('cart-total').textContent).toBe('£319.68');
  });

  it('BR-5 the header currency switch shows every price in that currency only', async () => {
    serveCatalogue();
    renderApp('/');
    const desk = within(await screen.findByRole('article', { name: 'Oak desk' }));
    expect(desk.getByTestId('price-GBP').textContent).toBe('£129.95');

    fireEvent.change(screen.getByRole('combobox', { name: 'Currency' }), {
      target: { value: 'EUR' },
    });

    expect(desk.getByTestId('price-EUR').textContent).toBe('€149.95');
    expect(desk.queryByTestId('price-GBP')).toBeNull();
    const adapter = screen.getByRole('article', { name: 'UK plug adapter' });
    expect(within(adapter).getByTestId('price-EUR').textContent).toBe('Not available in EUR');
    expect(adapter.getAttribute('aria-disabled')).toBe('true');
    expect(window.localStorage.getItem('fena.preferences.v1')).toContain('"currency":"EUR"');
  });

  it('AC-1-12 adding the same product again raises its quantity; a second line never appears', async () => {
    serveCatalogue();
    renderApp('/');
    const add = await screen.findByRole('button', { name: 'Add to cart: Oak desk' });

    fireEvent.click(add);
    fireEvent.click(add);
    fireEvent.click(screen.getByRole('button', { name: 'Add to cart: UK plug adapter' }));

    const deskLines = screen.getAllByRole('spinbutton', { name: 'Quantity of Oak desk' });
    expect(deskLines).toHaveLength(1);
    expect(deskLines[0]).toHaveProperty('value', '2');
    expect(screen.getAllByRole('spinbutton')).toHaveLength(2);
    expect(screen.getByRole('link', { name: /Checkout/ }).textContent).toBe('Checkout (2)');
  });

  it('removes a line from the cart', async () => {
    serveCatalogue();
    renderApp('/');
    fireEvent.click(await screen.findByRole('button', { name: 'Add to cart: Oak desk' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove Oak desk' }));
    expect(screen.queryByRole('spinbutton')).toBeNull();
    screen.getByText('Your cart is empty.');
  });

  it('shows an error with a retry when the catalogue cannot be loaded', async () => {
    fakeApi(() => ({
      status: 404,
      body: { error: { code: 'ROUTE_NOT_FOUND', message: 'Gone.' } },
    }));
    renderApp('/');
    expect((await screen.findByRole('alert')).textContent).toContain('Gone.');
    screen.getByRole('button', { name: 'Try again' });
  });

  it('unknown paths show the 404 page', () => {
    serveCatalogue();
    renderApp('/no-such-page');
    screen.getByRole('heading', { name: 'Page not found' });
  });
});
