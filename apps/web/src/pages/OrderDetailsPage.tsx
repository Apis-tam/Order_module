import { formatMoney, type OrderAction, type OrderDetailsDto } from '@fena/shared';
import { useEffect, useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ApiError } from '../api/client';
import { useOrder, useOrderAction } from '../api/queries';
import { ErrorNotice, Loading } from '../components/Feedback';
import { PriceBreakdown } from '../components/PriceBreakdown';
import { formatRemaining, remainingMs } from '../domain/countdown';
import { describeError } from '../domain/error-messages';
import { COUNTRY_NAME } from '../preferences/preferences';
import {
  ACTION_LABEL,
  ACTION_RESULT_MESSAGE,
  emailStatusLabel,
  formatDateTime,
  formatRate,
  formatTime,
  ORDER_STATUS_LABEL,
  PAYMENT_STATUS_LABEL,
  refundStatusLabel,
} from '../domain/labels';

/**
 * AC-14-6: time left to pay. `receivedAt` is when the response arrived (client clock); the
 * countdown runs from the response's serverTime, so a wrong client clock does not matter.
 */
function Countdown({ order, receivedAt }: { order: OrderDetailsDto; receivedAt: number }) {
  const [now, setNow] = useState(receivedAt);
  const left = remainingMs(order, receivedAt, now);
  const running = left > 0;
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => {
      setNow(Date.now());
    }, 1000);
    return () => {
      clearInterval(timer);
    };
  }, [running]);
  if (!running) {
    return <span>The payment window has closed. The order will be cancelled shortly.</span>;
  }
  return (
    <span>
      <span role="timer" className="countdown">
        {formatRemaining(left)}
      </span>{' '}
      (until {formatTime(order.expiresAt)})
    </span>
  );
}

function StatusRow({
  term,
  label,
  children,
}: {
  term: string;
  label: string;
  children: ReactNode;
}) {
  return (
    <div className="status-row">
      <dt>{label}</dt>
      <dd data-testid={`status-${term}`}>{children}</dd>
    </div>
  );
}

/**
 * BR-13 (as asked on 2026-12-08): a refund cannot be undone, so the customer confirms it with
 * the amount first. Payments run on one click.
 */
function RefundConfirmation({
  order,
  disabled,
  onConfirm,
  onCancel,
}: {
  order: OrderDetailsDto;
  disabled: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <div role="alertdialog" aria-labelledby="refund-confirm-text" className="notice notice-warning">
      <p id="refund-confirm-text">
        Refund {formatMoney(order.totals.totalMinor, order.currency)} in full? The order cannot be
        paid again after a refund.
      </p>
      <div className="actions">
        <button
          type="button"
          className="button button-primary"
          disabled={disabled}
          onClick={onConfirm}
        >
          Confirm refund
        </button>
        <button type="button" className="button" disabled={disabled} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}

/** Buttons come only from availableActions (section 6.3, AC-14-5); results and 409s are shown. */
function OrderActions({ order }: { order: OrderDetailsDto }) {
  const action = useOrderAction(order.id);
  const [confirming, setConfirming] = useState(false);
  const canRefund = order.availableActions.includes('request_refund');
  const run = (available: OrderAction) => {
    if (available === 'request_refund') {
      setConfirming(true);
      return;
    }
    action.mutate(available);
  };
  return (
    <div className="order-actions">
      <div role="group" aria-label="Order actions" className="actions">
        {order.availableActions.map((available) => (
          <button
            key={available}
            type="button"
            className={
              available === 'simulate_payment_success' ? 'button button-primary' : 'button'
            }
            disabled={action.isPending || (available === 'request_refund' && confirming)}
            onClick={() => {
              run(available);
            }}
          >
            {ACTION_LABEL[available]}
          </button>
        ))}
      </div>
      {confirming && canRefund && (
        <RefundConfirmation
          order={order}
          disabled={action.isPending}
          onConfirm={() => {
            setConfirming(false);
            action.mutate('request_refund');
          }}
          onCancel={() => {
            setConfirming(false);
          }}
        />
      )}
      {order.availableActions.length === 0 && (
        <p className="muted">No actions are available for this order.</p>
      )}
      {action.isPending && (
        <p role="status" className="muted">
          Sending…
        </p>
      )}
      {action.isSuccess && (
        <p role="status" className="notice notice-success">
          {ACTION_RESULT_MESSAGE[action.data.result]}
        </p>
      )}
      {action.isError && (
        <div role="alert" className="notice notice-error">
          {describeError(action.error)
            .map((error) => error.message)
            .join(' ')}
        </div>
      )}
    </div>
  );
}

function OrderView({ order, receivedAt }: { order: OrderDetailsDto; receivedAt: number }) {
  return (
    <article className="order">
      <h1>
        Order <span className="order-id">{order.id}</span>
      </h1>
      <p className="muted">
        Placed {formatDateTime(order.createdAt)} by {order.customer.name} ({order.customer.email}
        ).{' '}
        <Link to={`/orders?${new URLSearchParams({ email: order.customer.email }).toString()}`}>
          All orders for this email
        </Link>
      </p>

      <section className="card" aria-labelledby="status-heading">
        <h2 id="status-heading">Status</h2>
        <dl className="status-list">
          <StatusRow term="order" label="Order status">
            {ORDER_STATUS_LABEL[order.orderStatus]}
          </StatusRow>
          <StatusRow term="payment" label="Payment status">
            {PAYMENT_STATUS_LABEL[order.paymentStatus]}
          </StatusRow>
          <StatusRow term="delivery-country" label="Delivery country">
            {COUNTRY_NAME[order.deliveryCountry]} ({order.deliveryCountry}), VAT{' '}
            {formatRate(order.vatRateBp)}
          </StatusRow>
          <StatusRow term="currency" label="Currency">
            {order.currency}
          </StatusRow>
          <StatusRow term="total" label="Total payable">
            {formatMoney(order.totals.totalMinor, order.currency)}
          </StatusRow>
          {order.paymentStatus === 'pending' && (
            <StatusRow term="countdown" label="Time left to pay">
              <Countdown key={receivedAt} order={order} receivedAt={receivedAt} />
            </StatusRow>
          )}
          <StatusRow term="email" label="Confirmation email">
            {emailStatusLabel(order.confirmationEmail, order.paymentStatus)}
          </StatusRow>
          {order.refund !== null && (
            <StatusRow term="refund" label="Refund">
              {refundStatusLabel(order.refund, order.currency)}
            </StatusRow>
          )}
        </dl>
        <OrderActions order={order} />
      </section>

      <section className="card" aria-labelledby="items-heading">
        <h2 id="items-heading">Items</h2>
        <PriceBreakdown pricing={order} />
      </section>

      <section className="card" aria-labelledby="attempts-heading">
        <h2 id="attempts-heading">Payment attempts</h2>
        {order.paymentAttempts.length === 0 ? (
          <p className="muted">None yet.</p>
        ) : (
          <ol className="attempts">
            {order.paymentAttempts.map((attempt) => (
              <li key={attempt.id}>
                {formatDateTime(attempt.createdAt)}:{' '}
                {attempt.outcome === 'success' ? 'succeeded' : 'failed (simulated)'}
              </li>
            ))}
          </ol>
        )}
      </section>
    </article>
  );
}

/** BR-6, BR-14: one order, refreshed every 2.5 s while it can still change (AC-14-4). */
export function OrderDetailsPage() {
  const { orderId = '' } = useParams();
  const query = useOrder(orderId);

  if (query.isPending) return <Loading what="the order" />;
  // A failed first load has nothing to show; a failed refresh keeps the last data (below).
  if (query.isLoadingError) {
    if (query.error instanceof ApiError && query.error.code === 'ORDER_NOT_FOUND') {
      return (
        <div>
          <h1>Order not found</h1>
          <p>
            No order has this id. <Link to="/orders">Look up your orders by email</Link>.
          </p>
        </div>
      );
    }
    return (
      <ErrorNotice
        error={query.error}
        onRetry={() => {
          void query.refetch();
        }}
      />
    );
  }
  return (
    <>
      {query.isRefetchError && (
        <p className="notice notice-warning">
          The latest refresh failed; the details below may be out of date. Retrying…
        </p>
      )}
      <OrderView order={query.data} receivedAt={query.dataUpdatedAt} />
    </>
  );
}
