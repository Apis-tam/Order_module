import {
  DEFAULT_VAT_RATES_BP,
  type Country,
  type CreateOrderRequest,
  type OrderAction,
  type OrderDetailsDto,
  type OrderSummaryDto,
  type PaymentResultDto,
  type ProductDto,
  type QuoteDto,
} from '@fena/shared';
import { QueryClient, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { listPollIntervalFor, pollIntervalFor } from '../domain/polling';
import { ApiError, apiRequest } from './client';

export const queryKeys = {
  products: ['products'] as const,
  orderLists: ['orders', 'list'] as const,
  orders: (email: string) => ['orders', 'list', email] as const,
  order: (orderId: string) => ['orders', 'detail', orderId] as const,
};

/** Retries only what may pass on its own (no answer, 5xx); a 4xx answer will not change. */
export function shouldRetry(failureCount: number, error: unknown): boolean {
  if (failureCount >= 2) return false;
  return !(error instanceof ApiError) || error.status === 0 || error.status >= 500;
}

export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: { queries: { retry: shouldRetry }, mutations: { retry: false } },
  });
}

interface Catalogue {
  products: ProductDto[];
  vatRatesBp: Readonly<Record<Country, number>>;
}

const catalogueQuery = {
  queryKey: queryKeys.products,
  queryFn: async ({ signal }: { signal: AbortSignal }): Promise<Catalogue> => {
    const body = await apiRequest<{ products: ProductDto[]; vatRatesBp?: Catalogue['vatRatesBp'] }>(
      '/products',
      { signal },
    );
    return { products: body.products, vatRatesBp: body.vatRatesBp ?? DEFAULT_VAT_RATES_BP };
  },
};

export function useProducts() {
  return useQuery({ ...catalogueQuery, select: (catalogue) => catalogue.products });
}

/** The API's configured VAT rates (A8), for the cart total; the defaults until they load. */
export function useVatRates(): Readonly<Record<Country, number>> {
  return (
    useQuery({ ...catalogueQuery, select: (catalogue) => catalogue.vatRatesBp }).data ??
    DEFAULT_VAT_RATES_BP
  );
}

/** BR-14: one order; re-read every 2.5 s while it can still change (AC-14-4). */
export function useOrder(orderId: string) {
  return useQuery({
    queryKey: queryKeys.order(orderId),
    queryFn: async ({ signal }) =>
      (
        await apiRequest<{ order: OrderDetailsDto }>(`/orders/${encodeURIComponent(orderId)}`, {
          signal,
        })
      ).order,
    refetchInterval: (query) => pollIntervalFor(query.state.data),
  });
}

/** A13, OQ-4: the orders of one customer email; nothing is requested without an email. */
export function useOrders(email: string | null) {
  return useQuery({
    queryKey: queryKeys.orders(email ?? ''),
    queryFn: async ({ signal }) =>
      (
        await apiRequest<{ orders: OrderSummaryDto[] }>(
          `/orders?${new URLSearchParams({ email: email ?? '' }).toString()}`,
          { signal },
        )
      ).orders,
    enabled: email !== null,
    refetchInterval: (query) => listPollIntervalFor(query.state.data),
  });
}

export interface CheckoutStep {
  kind: 'quote' | 'order';
  request: CreateOrderRequest;
}

export type CheckoutResult =
  { kind: 'quote'; quote: QuoteDto } | { kind: 'order'; order: OrderDetailsDto };

async function runCheckoutStep({ kind, request }: CheckoutStep): Promise<CheckoutResult> {
  const options = { method: 'POST', body: request } as const;
  if (kind === 'quote') {
    return { kind, quote: (await apiRequest<{ quote: QuoteDto }>('/orders/quote', options)).quote };
  }
  return { kind, order: (await apiRequest<{ order: OrderDetailsDto }>('/orders', options)).order };
}

/** "Review price" (OQ-5, reserves nothing) and "Place order" share one request and one result. */
export function useCheckout() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: runCheckoutStep,
    onSuccess: async (result) => {
      if (result.kind !== 'order') return;
      queryClient.setQueryData(queryKeys.order(result.order.id), result.order);
      await queryClient.invalidateQueries({ queryKey: queryKeys.orderLists });
    },
  });
}

export type ActionResult = 'payment_succeeded' | 'payment_failed' | 'refund_requested';

export interface ActionOutcome {
  result: ActionResult;
  order: OrderDetailsDto;
}

async function pay(orderId: string, outcome: 'success' | 'failure'): Promise<ActionOutcome> {
  const { attempt, order } = await apiRequest<PaymentResultDto>(
    `/orders/${encodeURIComponent(orderId)}/payments`,
    { method: 'POST', body: { outcome } },
  );
  return { result: attempt.outcome === 'success' ? 'payment_succeeded' : 'payment_failed', order };
}

async function refund(orderId: string): Promise<ActionOutcome> {
  const { order } = await apiRequest<{ order: OrderDetailsDto }>(
    `/orders/${encodeURIComponent(orderId)}/refund`,
    { method: 'POST', body: {} },
  );
  return { result: 'refund_requested', order };
}

/** One request per action of section 6.3. A refund never carries an amount (AC-13-8). */
const ACTION_REQUESTS: Readonly<Record<OrderAction, (orderId: string) => Promise<ActionOutcome>>> =
  {
    simulate_payment_success: (orderId) => pay(orderId, 'success'),
    simulate_payment_failure: (orderId) => pay(orderId, 'failure'),
    request_refund: refund,
  };

/**
 * Runs an action from availableActions. Success shows the order from the response; a rejection
 * (409) re-reads the order, so the customer sees the status that caused it (AC-14-8).
 */
export function useOrderAction(orderId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (action: OrderAction) => ACTION_REQUESTS[action](orderId),
    onSuccess: async ({ order }) => {
      queryClient.setQueryData(queryKeys.order(orderId), order);
      await queryClient.invalidateQueries({ queryKey: queryKeys.orderLists });
    },
    onError: async () => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.order(orderId) });
    },
  });
}
