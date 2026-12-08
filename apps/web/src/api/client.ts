import { ERROR_CATALOGUE, type ErrorCode, type ErrorDetails } from '@fena/shared';
import { z } from 'zod';

/**
 * Codes for failures that carry no API error body: the request never reached the API, or the
 * answer was not the API's uniform error shape (for example an HTML page from a proxy).
 */
export type ClientErrorCode = 'NETWORK_ERROR' | 'UNEXPECTED_RESPONSE';

/** A failed API call. `status` is 0 when no response arrived. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: ErrorCode | ClientErrorCode;
  readonly details: ErrorDetails | undefined;

  constructor(
    status: number,
    code: ErrorCode | ClientErrorCode,
    message: string,
    details?: ErrorDetails,
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function isErrorCode(value: unknown): value is ErrorCode {
  return typeof value === 'string' && Object.hasOwn(ERROR_CATALOGUE, value);
}

/** The API's uniform error body (ADR-009), parsed where it enters the UI. */
const errorBodySchema = z.object({
  error: z.object({
    code: z.custom<ErrorCode>(isErrorCode),
    message: z.string(),
    details: z.record(z.string(), z.unknown()).optional(),
  }),
});

function toApiError(status: number, body: unknown): ApiError {
  const parsed = errorBodySchema.safeParse(body);
  if (!parsed.success) {
    return new ApiError(status, 'UNEXPECTED_RESPONSE', `Unexpected response (HTTP ${status}).`);
  }
  const { code, message, details } = parsed.data.error;
  return new ApiError(status, code, message, details);
}

export interface RequestOptions {
  method?: 'GET' | 'POST';
  body?: unknown;
  signal?: AbortSignal;
}

/**
 * Calls the API under /api (the Vite dev server proxies it). Success bodies are typed by the
 * contract in @fena/shared, which the API and the UI share; error bodies are parsed.
 */
export async function apiRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const { method = 'GET', body, signal } = options;
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      method,
      headers:
        body === undefined
          ? { Accept: 'application/json' }
          : { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    });
  } catch (error) {
    // A cancelled query is not a network failure; TanStack Query handles the abort itself.
    if (signal?.aborted === true) throw error;
    throw new ApiError(0, 'NETWORK_ERROR', 'The request did not reach the server.');
  }
  const payload: unknown = await response.json().catch(() => undefined);
  if (!response.ok) throw toApiError(response.status, payload);
  return payload as T;
}
