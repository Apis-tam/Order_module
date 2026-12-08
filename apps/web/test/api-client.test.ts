import { describe, expect, it, vi } from 'vitest';
import { ApiError, apiRequest } from '../src/api/client';

function respondWith(response: Response | Error) {
  const fetchMock = vi.fn(() =>
    response instanceof Error ? Promise.reject(response) : Promise.resolve(response),
  );
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

async function caught(promise: Promise<unknown>): Promise<ApiError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ApiError) return error;
    throw error;
  }
  throw new Error('Expected the request to fail');
}

describe('API client', () => {
  it('sends JSON to /api and returns the parsed body', async () => {
    const fetchMock = respondWith(Response.json({ quote: { ok: true } }));
    await expect(apiRequest('/orders/quote', { method: 'POST', body: { a: 1 } })).resolves.toEqual({
      quote: { ok: true },
    });
    expect(fetchMock).toHaveBeenCalledWith('/api/orders/quote', {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: '{"a":1}',
      signal: undefined,
    });
  });

  it('turns the uniform error body into an ApiError with code, message and details', async () => {
    respondWith(
      Response.json(
        {
          error: {
            code: 'COUPON_EXPIRED',
            message: 'Coupon SPRING5 has expired.',
            details: { couponCode: 'SPRING5' },
          },
        },
        { status: 422 },
      ),
    );
    const error = await caught(apiRequest('/orders'));
    expect([error.status, error.code, error.message, error.details]).toEqual([
      422,
      'COUPON_EXPIRED',
      'Coupon SPRING5 has expired.',
      { couponCode: 'SPRING5' },
    ]);
  });

  it('an error body that is not the API shape (for example a proxy page) is UNEXPECTED_RESPONSE', async () => {
    respondWith(new Response('<html>Bad gateway</html>', { status: 502 }));
    const error = await caught(apiRequest('/products'));
    expect([error.status, error.code]).toEqual([502, 'UNEXPECTED_RESPONSE']);

    respondWith(Response.json({ error: { code: 'SOMETHING_NEW', message: 'x' } }, { status: 400 }));
    expect((await caught(apiRequest('/products'))).code).toBe('UNEXPECTED_RESPONSE');
  });

  it('a request that never reaches the server is NETWORK_ERROR', async () => {
    respondWith(new TypeError('Failed to fetch'));
    const error = await caught(apiRequest('/products'));
    expect([error.status, error.code]).toEqual([0, 'NETWORK_ERROR']);
  });
});
