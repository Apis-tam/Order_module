import type { OrderDetailsDto, OrderSummaryDto, ProductDto } from '@fena/shared';
import { vi } from 'vitest';

export const ORDER_ID = '0b9e7c1e-6f2a-4d3b-9a7c-1f2e3d4c5b6a';

export const DESK: ProductDto = {
  id: 'prod-oak-desk',
  name: 'Oak desk',
  shortDescription: 'Solid oak writing desk.',
  category: 'furniture',
  inStock: 25,
  allowSellingWhenOutOfStock: false,
  priceList: { gbpMinor: 12995, eurMinor: 14995 },
};

export const ADAPTER: ProductDto = {
  id: 'prod-uk-plug-adapter',
  name: 'UK plug adapter',
  shortDescription: 'Sold in GBP only.',
  category: 'electronics',
  inStock: 2,
  allowSellingWhenOutOfStock: false,
  priceList: { gbpMinor: 1299, eurMinor: null },
};

export const MONITOR: ProductDto = {
  id: 'prod-4k-monitor',
  name: '4K monitor',
  shortDescription: 'Made to order.',
  category: 'electronics',
  inStock: 0,
  allowSellingWhenOutOfStock: true,
  priceList: { gbpMinor: 18999, eurMinor: 21999 },
};

export const SOLD_OUT: ProductDto = {
  id: 'prod-sold-out',
  name: 'Sold-out lamp',
  shortDescription: 'Gone.',
  category: null,
  inStock: 0,
  allowSellingWhenOutOfStock: false,
  priceList: { gbpMinor: 500, eurMinor: 600 },
};

/** A pending GB order for two oak desks with 10 minutes left. */
export function orderDetails(overrides: Partial<OrderDetailsDto> = {}): OrderDetailsDto {
  return {
    id: ORDER_ID,
    customer: { id: 'cust-anna-smith', name: 'Anna Smith', email: 'anna@example.com' },
    currency: 'GBP',
    deliveryCountry: 'GB',
    vatRateBp: 2000,
    coupon: null,
    lines: [
      {
        productId: DESK.id,
        productName: DESK.name,
        category: 'furniture',
        unitPriceMinor: 12995,
        quantity: 2,
        subtotalMinor: 25990,
        discountMinor: 0,
        taxableMinor: 25990,
        vatMinor: 5198,
        totalMinor: 31188,
      },
    ],
    totals: {
      subtotalMinor: 25990,
      discountTotalMinor: 0,
      taxableTotalMinor: 25990,
      vatTotalMinor: 5198,
      totalMinor: 31188,
    },
    paymentStatus: 'pending',
    orderStatus: 'awaiting_payment',
    createdAt: '2026-12-06T10:00:00.000Z',
    expiresAt: '2026-12-06T10:10:00.000Z',
    paymentAttempts: [],
    refund: null,
    confirmationEmail: null,
    availableActions: ['simulate_payment_success', 'simulate_payment_failure'],
    serverTime: '2026-12-06T10:00:00.000Z',
    ...overrides,
  };
}

export function orderSummary(overrides: Partial<OrderSummaryDto> = {}): OrderSummaryDto {
  return {
    id: ORDER_ID,
    createdAt: '2026-12-06T10:00:00.000Z',
    expiresAt: '2026-12-06T10:10:00.000Z',
    currency: 'GBP',
    totalMinor: 31188,
    paymentStatus: 'pending',
    orderStatus: 'awaiting_payment',
    failedPaymentAttempts: 0,
    ...overrides,
  };
}

export interface ApiCall {
  method: string;
  path: string;
  body: unknown;
}

export interface FakeResponse {
  status: number;
  body?: unknown;
}

export function errorResponse(status: number, code: string, message: string, details?: object) {
  return { status, body: { error: { code, message, details } } };
}

/**
 * Replaces fetch with a fake API. The handler answers each call; every call is recorded, so a
 * test can check that no request was sent.
 */
export function fakeApi(handler: (call: ApiCall) => FakeResponse): ApiCall[] {
  const calls: ApiCall[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string, init?: RequestInit) => {
      const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined;
      const call = { method: init?.method ?? 'GET', path: input, body };
      calls.push(call);
      const response = handler(call);
      return Promise.resolve(
        new Response(response.body === undefined ? null : JSON.stringify(response.body), {
          status: response.status,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    }),
  );
  return calls;
}

export const sent = (calls: ApiCall[], method: string) => calls.filter((c) => c.method === method);
