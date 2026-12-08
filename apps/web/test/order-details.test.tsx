import type { OrderAction, OrderDetailsDto } from '@fena/shared';
import { fireEvent, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  errorResponse,
  fakeApi,
  ORDER_ID,
  orderDetails,
  sent,
  type FakeResponse,
} from './fixtures';
import { advance, renderApp, useFakeClock } from './render';

const DETAILS_PATH = `/api/orders/${ORDER_ID}`;

const PAID: Partial<OrderDetailsDto> = {
  paymentStatus: 'paid',
  orderStatus: 'confirmed',
  availableActions: ['request_refund'],
  paymentAttempts: [{ id: 1, outcome: 'success', createdAt: '2026-12-06T10:01:00.000Z' }],
};

const emailState = (status: 'pending' | 'sent'): Partial<OrderDetailsDto> => ({
  confirmationEmail: {
    status,
    attempts: status === 'sent' ? 1 : 0,
    lastError: null,
    sentAt: status === 'sent' ? '2026-12-06T10:01:05.000Z' : null,
  },
});

/** Serves GET of the order from a list of versions; the last one repeats. */
function serveVersions(versions: OrderDetailsDto[], onPost?: () => FakeResponse) {
  let index = 0;
  return fakeApi((call) => {
    if (call.method === 'POST' && onPost) return onPost();
    const order = versions[Math.min(index, versions.length - 1)];
    index += 1;
    return { status: 200, body: { order } };
  });
}

const actionButtons = () =>
  within(screen.getByRole('group', { name: 'Order actions' }))
    .queryAllByRole('button')
    .map((button) => button.textContent);

const statusOf = (term: string) => screen.getByTestId(`status-${term}`).textContent;

/** The poll interval passes; then a little more, so the response is read and rendered. */
async function nextPoll() {
  await advance(2500);
  await advance(100);
}

describe('order details (BR-6, BR-14)', () => {
  const cases: [string, Partial<OrderDetailsDto>, OrderAction[], string[]][] = [
    [
      'pending',
      {},
      ['simulate_payment_success', 'simulate_payment_failure'],
      ['Simulate successful payment', 'Simulate failed payment'],
    ],
    ['paid', PAID, ['request_refund'], ['Request full refund']],
    // Still "pending" in the database, but the window has closed: the API offers nothing.
    ['pending after expiresAt', {}, [], []],
  ];

  it.each(cases)(
    'AC-14-5 %s: the buttons are exactly the availableActions from the API',
    async (_name, overrides, availableActions, labels) => {
      serveVersions([orderDetails({ ...overrides, availableActions })]);
      renderApp(`/orders/${ORDER_ID}`);
      await screen.findByRole('heading', { name: `Order ${ORDER_ID}` });
      expect(actionButtons()).toEqual(labels);
    },
  );

  it('AC-6-1 shows lines, discount, VAT, total and human-readable statuses', async () => {
    serveVersions([orderDetails()]);
    renderApp(`/orders/${ORDER_ID}`);
    await screen.findByRole('heading', { name: `Order ${ORDER_ID}` });
    screen.getByRole('cell', { name: 'Oak desk' });
    expect(screen.getByTestId('total-payable').textContent).toBe('£311.88');
    expect(statusOf('order')).toBe('Awaiting payment');
    expect(statusOf('payment')).toBe('Pending');
    expect(statusOf('email')).toBe('Will be sent after a successful payment');
  });

  it('BR-6 shows the delivery country with its VAT rate, the currency and the total payable', async () => {
    serveVersions([orderDetails({ deliveryCountry: 'IE', vatRateBp: 2300, currency: 'EUR' })]);
    renderApp(`/orders/${ORDER_ID}`);
    await screen.findByRole('heading', { name: `Order ${ORDER_ID}` });
    expect(statusOf('delivery-country')).toBe('Ireland (IE), VAT 23%');
    expect(statusOf('currency')).toBe('EUR');
    expect(statusOf('total')).toBe('€311.88');
  });

  it('BR-13 a refund asks for confirmation with the amount; Cancel sends nothing', async () => {
    const calls = serveVersions([orderDetails(PAID)], () => ({
      status: 202,
      body: {
        order: orderDetails({
          ...PAID,
          paymentStatus: 'refund_pending',
          availableActions: [],
        }),
      },
    }));
    renderApp(`/orders/${ORDER_ID}`);
    await screen.findByRole('heading', { name: `Order ${ORDER_ID}` });

    fireEvent.click(screen.getByRole('button', { name: 'Request full refund' }));
    within(screen.getByRole('alertdialog')).getByText(/Refund £311\.88 in full\?/);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(sent(calls, 'POST')).toEqual([]);

    fireEvent.click(screen.getByRole('button', { name: 'Request full refund' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm refund' }));
    await screen.findByText(
      'Refund requested. It is processed in the background; the status below updates by itself.',
    );
    expect(statusOf('payment')).toBe('Refund in progress');
    expect(sent(calls, 'POST').map((c) => [c.path, c.body])).toEqual([
      [`/api/orders/${ORDER_ID}/refund`, {}],
    ]);
  });

  it('AC-7-1 (UI) a successful payment shows the result and the new statuses', async () => {
    const calls = serveVersions([orderDetails()]);
    renderApp(`/orders/${ORDER_ID}`);
    await screen.findByRole('heading', { name: `Order ${ORDER_ID}` });
    calls.length = 0;
    fakeApi((call) =>
      call.method === 'POST'
        ? {
            status: 200,
            body: {
              attempt: PAID.paymentAttempts?.[0],
              order: orderDetails({ ...PAID, ...emailState('pending') }),
            },
          }
        : { status: 200, body: { order: orderDetails({ ...PAID, ...emailState('pending') }) } },
    );

    fireEvent.click(screen.getByRole('button', { name: 'Simulate successful payment' }));

    await screen.findByText(
      'Payment succeeded. The order is confirmed and the confirmation email is on its way.',
    );
    expect(statusOf('payment')).toBe('Paid');
    expect(statusOf('order')).toBe('Confirmed');
    expect(statusOf('email')).toBe('Queued for sending');
    expect(actionButtons()).toEqual(['Request full refund']);
  });

  it('AC-14-8 a rejected action (409) shows the error and then the current statuses', async () => {
    const pending = orderDetails();
    const expired = orderDetails({
      paymentStatus: 'expired',
      orderStatus: 'cancelled',
      availableActions: [],
    });
    const calls = serveVersions([pending, expired], () =>
      errorResponse(409, 'PAYMENT_WINDOW_CLOSED', 'The payment window for this order has closed.'),
    );
    renderApp(`/orders/${ORDER_ID}`);
    await screen.findByRole('heading', { name: `Order ${ORDER_ID}` });

    fireEvent.click(screen.getByRole('button', { name: 'Simulate successful payment' }));

    expect((await screen.findByRole('alert')).textContent).toBe(
      'The payment window for this order has closed.',
    );
    await screen.findByText('Expired (not paid in time)');
    expect(statusOf('order')).toBe('Cancelled');
    expect(actionButtons()).toEqual([]);
    expect(sent(calls, 'POST')).toHaveLength(1);
  });

  it('AC-14-6 a pending order shows the time left to pay, counted on the server clock', async () => {
    useFakeClock('2030-01-01T00:00:00.000Z'); // the client clock is far off: it must not matter
    const clientStart = Date.now();
    // Like the real API, every response carries the server clock at that moment.
    fakeApi(() => {
      const elapsed = Date.now() - clientStart;
      const serverTime = new Date(Date.parse('2026-12-06T10:02:05.000Z') + elapsed).toISOString();
      return { status: 200, body: { order: orderDetails({ serverTime }) } };
    });
    renderApp(`/orders/${ORDER_ID}`);
    await advance(0);
    expect(screen.getByRole('timer').textContent).toBe('7:55');

    await advance(1000);
    expect(screen.getByRole('timer').textContent).toBe('7:54');

    // One second after expiresAt (the API still says "pending" until the worker runs).
    await advance(475_000);
    screen.getByText('The payment window has closed. The order will be cancelled shortly.');
  });

  it('AC-14-4 polls every 2.5 s while the order can change and stops once it cannot', async () => {
    useFakeClock('2026-12-06T10:00:00.000Z');
    const calls = serveVersions([
      orderDetails(),
      orderDetails({ ...PAID, ...emailState('pending') }),
      orderDetails({ ...PAID, ...emailState('sent') }),
    ]);
    renderApp(`/orders/${ORDER_ID}`);
    const reads = () => calls.filter((call) => call.path === DETAILS_PATH).length;

    await advance(0);
    expect(reads()).toBe(1);
    expect(statusOf('payment')).toBe('Pending');

    await nextPoll();
    expect(reads()).toBe(2);
    expect(statusOf('payment')).toBe('Paid');
    expect(statusOf('email')).toBe('Queued for sending');

    await nextPoll();
    expect(reads()).toBe(3);
    expect(statusOf('email')).toMatch(/^Sent /);

    // Paid and the email is sent: nothing can change without a user action, so polling stops.
    await advance(30_000);
    expect(reads()).toBe(3);
  });

  it('AC-6-4 an unknown order id shows "Order not found"', async () => {
    fakeApi(() => errorResponse(404, 'ORDER_NOT_FOUND', 'The order does not exist.'));
    renderApp(`/orders/${ORDER_ID}`);
    await screen.findByRole('heading', { name: 'Order not found' });
  });

  it('BR-13 shows the refund progress and its failure for manual follow-up', async () => {
    serveVersions([
      orderDetails({
        ...PAID,
        ...emailState('sent'),
        paymentStatus: 'refund_pending',
        availableActions: [],
        refund: {
          status: 'failed',
          amountMinor: 31188,
          attempts: 5,
          lastError: 'Simulated refund failure',
          createdAt: '2026-12-06T10:03:00.000Z',
        },
      }),
    ]);
    renderApp(`/orders/${ORDER_ID}`);
    await screen.findByRole('heading', { name: `Order ${ORDER_ID}` });
    expect(statusOf('payment')).toBe('Refund in progress');
    expect(statusOf('refund')).toBe(
      'Failed after 5 attempts. The shop will complete the refund of £311.88 manually.',
    );
  });
});
