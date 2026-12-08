import { act, render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { vi } from 'vitest';
import { createQueryClient } from '../src/api/queries';
import { AppProviders, AppRoutes } from '../src/App';

/** Renders the whole app at `path`, with the real providers, router and query settings. */
export function renderApp(path: string) {
  return render(
    <AppProviders queryClient={createQueryClient()} storage={window.localStorage}>
      <MemoryRouter initialEntries={[path]}>
        <AppRoutes />
      </MemoryRouter>
    </AppProviders>,
  );
}

/** Puts a saved cart in localStorage, as a previous visit would have left it. */
export function savedCart(lines: { productId: string; quantity: string }[]): void {
  window.localStorage.setItem('fena.cart.v1', JSON.stringify(lines));
}

/**
 * Real timers: lets pending async work (a mutation, a query) run, so a test can check that a
 * request was NOT sent.
 */
export async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
}

/** With fake timers: lets time pass and React finish the resulting updates. */
export async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

export function useFakeClock(isoTime: string): void {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
    now: Date.parse(isoTime),
  });
}
