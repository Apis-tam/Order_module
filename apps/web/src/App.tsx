import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { Route, Routes } from 'react-router-dom';
import type { CartStorage } from './cart/cart';
import { CartProvider } from './cart/CartContext';
import { Layout } from './components/Layout';
import { CataloguePage } from './pages/CataloguePage';
import { CheckoutPage } from './pages/CheckoutPage';
import { NotFoundPage } from './pages/NotFoundPage';
import { OrderDetailsPage } from './pages/OrderDetailsPage';
import { OrdersPage } from './pages/OrdersPage';
import { PreferencesProvider } from './preferences/PreferencesContext';

/**
 * Server state (TanStack Query), the customer's currency and delivery country, and the cart
 * (client state). Tests use the same providers.
 */
export function AppProviders({
  queryClient,
  storage,
  children,
}: {
  queryClient: QueryClient;
  storage: CartStorage | undefined;
  children: ReactNode;
}) {
  return (
    <QueryClientProvider client={queryClient}>
      <PreferencesProvider storage={storage}>
        <CartProvider storage={storage}>{children}</CartProvider>
      </PreferencesProvider>
    </QueryClientProvider>
  );
}

export function AppRoutes() {
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<CataloguePage />} />
        <Route path="checkout" element={<CheckoutPage />} />
        <Route path="orders" element={<OrdersPage />} />
        <Route path="orders/:orderId" element={<OrderDetailsPage />} />
        <Route path="*" element={<NotFoundPage />} />
      </Route>
    </Routes>
  );
}
