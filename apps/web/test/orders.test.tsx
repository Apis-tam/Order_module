import { fireEvent, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { errorResponse, fakeApi, orderSummary } from './fixtures';
import { renderApp, settle } from './render';

const NEWER = '11111111-1111-4111-8111-111111111111';
const OLDER = '22222222-2222-4222-8222-222222222222';

describe('my orders (BR-14, A13)', () => {
  it('AC-14-9 without an email no list is shown and nothing is requested', async () => {
    const calls = fakeApi(() => ({ status: 500 }));
    renderApp('/orders');
    await settle();
    screen.getByLabelText('Email');
    expect(screen.queryByRole('table')).toBeNull();
    expect(calls).toEqual([]);
  });

  it('AC-14-9 an invalid email is reported and not sent', async () => {
    const calls = fakeApi(() => ({ status: 500 }));
    renderApp('/orders');
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'anna@' } });
    fireEvent.click(screen.getByRole('button', { name: 'Show orders' }));
    await settle();
    screen.getByText('Enter a valid email address.');
    expect(calls).toEqual([]);
  });

  it('AC-14-1 lists the orders in the order the API returns (newest first) with total and both statuses', async () => {
    const calls = fakeApi(() => ({
      status: 200,
      body: {
        orders: [
          orderSummary({ id: NEWER, createdAt: '2026-12-06T11:00:00.000Z' }),
          orderSummary({
            id: OLDER,
            paymentStatus: 'refunded',
            orderStatus: 'refunded',
            currency: 'EUR',
            totalMinor: 123456,
          }),
        ],
      },
    }));
    renderApp('/orders');
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: ' Anna@Example.com ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Show orders' }));

    const table = await screen.findByRole('table');
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows.map((row) => within(row).getByRole('link').textContent)).toEqual([NEWER, OLDER]);
    const older = within(rows[1] as HTMLElement);
    older.getByText('€1,234.56');
    expect(older.getAllByText('Refunded')).toHaveLength(2);
    expect(calls[0]?.path).toBe('/api/orders?email=anna%40example.com');
  });

  it('A10 the payment column shows failed payment attempts', async () => {
    fakeApi(() => ({
      status: 200,
      body: { orders: [orderSummary({ id: NEWER, failedPaymentAttempts: 2 })] },
    }));
    renderApp('/orders?email=anna%40example.com');
    const table = await screen.findByRole('table');
    within(table).getByText('Pending');
    within(table).getByText('2 failed payment attempts');
  });

  it('AC-14-2 a known email without orders gets an "no orders" message', async () => {
    fakeApi(() => ({ status: 200, body: { orders: [] } }));
    renderApp('/orders?email=anna%40example.com');
    await screen.findByText('No orders yet for anna@example.com.');
  });

  it('AC-14-3 an unknown email gets the "no customer" message', async () => {
    fakeApi(() => errorResponse(404, 'CUSTOMER_NOT_FOUND', 'No customer has this email address.'));
    renderApp('/orders?email=nobody%40example.com');
    expect((await screen.findByRole('alert')).textContent).toContain(
      'No customer has this email address.',
    );
  });
});
