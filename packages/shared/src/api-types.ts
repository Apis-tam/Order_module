/** Response bodies of the HTTP API. Timestamps are ISO 8601 strings; amounts are minor units. */
import type { Country, Currency, ProductCategory } from './domain';
import type { OrderTotals, PricedLine } from './pricing';
import type { OrderAction, OrderStatus, PaymentStatus } from './status';

export interface ProductDto {
  id: string;
  name: string;
  shortDescription: string;
  category: ProductCategory;
  inStock: number;
  allowSellingWhenOutOfStock: boolean;
  /** Ex-VAT prices; null means "not available in this currency" (OQ-12). */
  priceList: { gbpMinor: number | null; eurMinor: number | null };
}

export interface AppliedCouponDto {
  code: string;
  discountPercentage: number;
  category: ProductCategory;
}

/** Price preview (POST /api/orders/quote) and the pricing part of an order. */
export interface QuoteDto {
  currency: Currency;
  deliveryCountry: Country;
  vatRateBp: number;
  coupon: AppliedCouponDto | null;
  lines: PricedLine[];
  totals: OrderTotals;
}

export type PaymentAttemptOutcome = 'success' | 'failed';

export interface PaymentAttemptDto {
  id: number;
  outcome: PaymentAttemptOutcome;
  createdAt: string;
}

export type RefundStatus = 'pending' | 'succeeded' | 'failed';

export interface RefundDto {
  status: RefundStatus;
  amountMinor: number;
  attempts: number;
  lastError: string | null;
  createdAt: string;
}

export type NotificationStatus = 'pending' | 'sent' | 'failed';

/** The payment confirmation email (BR-10, R9); written by the API at T3, updated by the worker. */
export interface ConfirmationEmailDto {
  status: NotificationStatus;
  attempts: number;
  lastError: string | null;
  sentAt: string | null;
}

export interface OrderDetailsDto extends QuoteDto {
  id: string;
  customer: { id: string; name: string; email: string };
  paymentStatus: PaymentStatus;
  orderStatus: OrderStatus;
  createdAt: string;
  expiresAt: string;
  paymentAttempts: PaymentAttemptDto[];
  refund: RefundDto | null;
  /** null until the order is paid. */
  confirmationEmail: ConfirmationEmailDto | null;
  availableActions: OrderAction[];
  /** The server clock when the response was built, for a countdown that ignores client skew. */
  serverTime: string;
}

export interface OrderSummaryDto {
  id: string;
  createdAt: string;
  expiresAt: string;
  currency: Currency;
  totalMinor: number;
  paymentStatus: PaymentStatus;
  orderStatus: OrderStatus;
  /** A10: failed simulated payment attempts, shown in the customer's order list. */
  failedPaymentAttempts: number;
}

export interface PaymentResultDto {
  attempt: PaymentAttemptDto;
  order: OrderDetailsDto;
}
