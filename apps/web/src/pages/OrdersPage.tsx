import { emailSchema, formatMoney, type OrderSummaryDto } from '@fena/shared';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ApiError } from '../api/client';
import { useOrders } from '../api/queries';
import { ErrorNotice, Loading } from '../components/Feedback';
import { TextField } from '../components/TextField';
import { formatDateTime, ORDER_STATUS_LABEL, PAYMENT_STATUS_LABEL } from '../domain/labels';

const INVALID_EMAIL = 'Enter a valid email address.';

/** A10: failed simulated payments next to the payment status. */
function failedAttemptsText(count: number): string | null {
  if (count === 0) return null;
  return `${count} failed payment attempt${count === 1 ? '' : 's'}`;
}

function EmailForm({ initial, onSubmit }: { initial: string; onSubmit: (email: string) => void }) {
  const [value, setValue] = useState(initial);
  const [error, setError] = useState<string | undefined>(undefined);
  return (
    <form
      noValidate
      className="card inline-form"
      onSubmit={(event) => {
        event.preventDefault();
        const parsed = emailSchema.safeParse(value);
        if (!parsed.success) {
          setError(INVALID_EMAIL);
          return;
        }
        setError(undefined);
        onSubmit(parsed.data);
      }}
    >
      <TextField
        label="Email"
        type="email"
        autoComplete="email"
        inputMode="email"
        value={value}
        onChange={setValue}
        error={error}
      />
      <button type="submit" className="button button-primary">
        Show orders
      </button>
    </form>
  );
}

function OrderTable({ orders }: { orders: readonly OrderSummaryDto[] }) {
  return (
    <table className="responsive-table">
      <thead>
        <tr>
          <th scope="col">Order</th>
          <th scope="col">Created</th>
          <th scope="col" className="num">
            Total
          </th>
          <th scope="col">Payment</th>
          <th scope="col">Order status</th>
        </tr>
      </thead>
      <tbody>
        {orders.map((order) => (
          <tr key={order.id}>
            <td data-label="Order">
              <Link to={`/orders/${order.id}`} className="order-id">
                {order.id}
              </Link>
            </td>
            <td data-label="Created">{formatDateTime(order.createdAt)}</td>
            <td data-label="Total" className="num">
              {formatMoney(order.totalMinor, order.currency)}
            </td>
            <td data-label="Payment">
              <span>
                {PAYMENT_STATUS_LABEL[order.paymentStatus]}
                {failedAttemptsText(order.failedPaymentAttempts) !== null && (
                  <span className="muted payment-failures">
                    {failedAttemptsText(order.failedPaymentAttempts)}
                  </span>
                )}
              </span>
            </td>
            <td data-label="Order status">{ORDER_STATUS_LABEL[order.orderStatus]}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function OrderList({ email }: { email: string }) {
  const query = useOrders(email);
  if (query.isPending) return <Loading what="orders" />;
  if (query.isLoadingError) {
    const unknownEmail =
      query.error instanceof ApiError && query.error.code === 'CUSTOMER_NOT_FOUND';
    return (
      <ErrorNotice
        error={query.error}
        onRetry={
          unknownEmail
            ? undefined
            : () => {
                void query.refetch();
              }
        }
      />
    );
  }
  if (query.data.length === 0) {
    return (
      <>
        <p>No orders yet for {email}.</p>
        <p>
          <Link to="/">Browse the catalogue</Link>
        </p>
      </>
    );
  }
  return <OrderTable orders={query.data} />;
}

/**
 * BR-14, A13, OQ-4: orders are looked up by customer email (there is no login). The email is
 * kept in the address (?email=) so the list can be reloaded and linked; without a valid email
 * nothing is requested (AC-14-9).
 */
export function OrdersPage() {
  const [params, setParams] = useSearchParams();
  const fromAddress = params.get('email') ?? '';
  const parsed = emailSchema.safeParse(fromAddress);
  const email = parsed.success ? parsed.data : null;
  return (
    <div>
      <h1>My orders</h1>
      <EmailForm
        key={fromAddress}
        initial={fromAddress}
        onSubmit={(value) => {
          setParams({ email: value });
        }}
      />
      {email === null ? (
        <p className="muted">Enter the email address of your customer account to see its orders.</p>
      ) : (
        <OrderList email={email} />
      )}
    </div>
  );
}
