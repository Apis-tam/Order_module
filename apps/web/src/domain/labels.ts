import {
  formatMoney,
  type ConfirmationEmailDto,
  type Currency,
  type OrderAction,
  type OrderStatus,
  type PaymentStatus,
  type ProductCategory,
  type ProductDto,
  type RefundDto,
} from '@fena/shared';
import type { ActionResult } from '../api/queries';

/** Human-readable names for the API's codes. Records, so a new status needs a label to compile. */
export const PAYMENT_STATUS_LABEL: Readonly<Record<PaymentStatus, string>> = {
  pending: 'Pending',
  paid: 'Paid',
  refund_pending: 'Refund in progress',
  refunded: 'Refunded',
  expired: 'Expired (not paid in time)',
};

export const ORDER_STATUS_LABEL: Readonly<Record<OrderStatus, string>> = {
  awaiting_payment: 'Awaiting payment',
  confirmed: 'Confirmed',
  cancelled: 'Cancelled',
  refunded: 'Refunded',
};

export const ACTION_LABEL: Readonly<Record<OrderAction, string>> = {
  simulate_payment_success: 'Simulate successful payment',
  simulate_payment_failure: 'Simulate failed payment',
  request_refund: 'Request full refund',
};

export const ACTION_RESULT_MESSAGE: Readonly<Record<ActionResult, string>> = {
  payment_succeeded:
    'Payment succeeded. The order is confirmed and the confirmation email is on its way.',
  payment_failed:
    'The simulated payment failed. The order still awaits payment; you can try again until it expires.',
  refund_requested:
    'Refund requested. It is processed in the background; the status below updates by itself.',
};

export function categoryLabel(category: ProductCategory): string {
  if (category === null) return 'No category';
  return category === 'furniture' ? 'Furniture' : 'Electronics';
}

const LOW_STOCK = 5;

type Stock = Pick<ProductDto, 'inStock' | 'allowSellingWhenOutOfStock'>;

/**
 * A3: how many units of the product an order may hold. null means no limit: the product can be
 * sold while out of stock (allowSellingWhenOutOfStock), so inStock may go negative.
 */
export function stockLimit(product: Stock): number | null {
  return product.allowSellingWhenOutOfStock ? null : Math.max(product.inStock, 0);
}

/** A3: a product without stock can still be ordered when allowSellingWhenOutOfStock is set. */
export function canAddToCart(product: Stock): boolean {
  return stockLimit(product) !== 0;
}

/**
 * Why one more unit cannot go into the cart, or null when it can (A1, A3): the product has no
 * price in the chosen currency, it is out of stock, or the cart already holds all the stock.
 */
export function addBlockedReason(
  product: Stock & Pick<ProductDto, 'priceList'>,
  currency: Currency,
  inCart: number,
): string | null {
  if (priceIn(product, currency) === null) return `Not sold in ${currency}`;
  const limit = stockLimit(product);
  if (limit === 0) return 'Out of stock';
  if (limit !== null && inCart >= limit) return `All ${limit} in stock are in your cart`;
  return null;
}

export function stockLabel(product: Stock): string {
  if (product.inStock > LOW_STOCK) return `In stock (${product.inStock})`;
  if (product.inStock > 0) return `Only ${product.inStock} left`;
  return product.allowSellingWhenOutOfStock ? 'Out of stock, can still be ordered' : 'Out of stock';
}

/** OQ-12: the ex-VAT price in one currency, or null when the product is not sold in it. */
export function priceIn(product: Pick<ProductDto, 'priceList'>, currency: Currency): number | null {
  return currency === 'GBP' ? product.priceList.gbpMinor : product.priceList.eurMinor;
}

/** 2000 bp → "20%", 1250 bp → "12.5%". */
export function formatRate(basisPoints: number): string {
  return `${basisPoints / 100}%`;
}

const DATE_TIME = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
const TIME = new Intl.DateTimeFormat('en-GB', { timeStyle: 'medium' });

export function formatDateTime(iso: string): string {
  return DATE_TIME.format(new Date(iso));
}

export function formatTime(iso: string): string {
  return TIME.format(new Date(iso));
}

const attemptsText = (attempts: number) => `${attempts} attempt${attempts === 1 ? '' : 's'}`;

/** BR-10, BR-11, R9: the confirmation email as the customer should read it. */
export function emailStatusLabel(
  email: ConfirmationEmailDto | null,
  paymentStatus: PaymentStatus,
): string {
  if (email === null) {
    return paymentStatus === 'pending'
      ? 'Will be sent after a successful payment'
      : 'None (the order was not paid)';
  }
  switch (email.status) {
    case 'pending':
      return email.attempts === 0
        ? 'Queued for sending'
        : `Retrying after ${attemptsText(email.attempts)} failed`;
    case 'sent':
      return `Sent ${email.sentAt === null ? '' : formatDateTime(email.sentAt)}`.trim();
    case 'failed':
      return `Could not be delivered after ${attemptsText(email.attempts)}. The shop can re-send it.`;
  }
}

/** BR-13, R8: refund progress, including the failure that waits for manual follow-up (T8). */
export function refundStatusLabel(refund: RefundDto, currency: Currency): string {
  const amount = formatMoney(refund.amountMinor, currency);
  switch (refund.status) {
    case 'pending':
      return refund.attempts === 0
        ? `Refund of ${amount} is being processed`
        : `Refund of ${amount} is being retried after ${attemptsText(refund.attempts)} failed`;
    case 'succeeded':
      return `${amount} refunded`;
    case 'failed':
      return `Failed after ${attemptsText(refund.attempts)}. The shop will complete the refund of ${amount} manually.`;
  }
}
