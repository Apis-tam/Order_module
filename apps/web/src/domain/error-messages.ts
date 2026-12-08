import {
  MAX_LINES_PER_ORDER,
  MAX_QUANTITY_PER_LINE,
  type ErrorCode,
  type ErrorDetails,
} from '@fena/shared';
import { z } from 'zod';
import { ApiError } from '../api/client';

/** The checkout fields an error can belong to. */
export type FormField = 'email' | 'couponCode' | 'items';

/** A message for the customer, placed next to a field or a cart line when it names one. */
export interface UiError {
  message: string;
  field?: FormField;
  productId?: string;
}

export const QUANTITY_MESSAGE = `Quantity must be a whole number from 1 to ${MAX_QUANTITY_PER_LINE}.`;
const DUPLICATE_MESSAGE = 'This product appears more than once. Use one line per product.';
const GENERIC_MESSAGE = 'Something went wrong. Please try again.';

/**
 * Where each catalogue error is shown. A Record over every code, so a new code in the catalogue
 * does not compile until it has a place. null = a page-level message.
 */
const FIELD_FOR_CODE: Readonly<Record<ErrorCode, FormField | null>> = {
  VALIDATION_FAILED: null, // placed per issue, see describeIssue
  CUSTOMER_NOT_FOUND: 'email',
  UNSUPPORTED_DELIVERY_COUNTRY: 'email',
  UNSUPPORTED_CURRENCY: 'email',
  COUPON_INVALID: 'couponCode',
  COUPON_EXPIRED: 'couponCode',
  COUPON_NOT_APPLICABLE: 'couponCode',
  COUPON_UNAVAILABLE: 'couponCode',
  PRODUCT_NOT_FOUND: 'items',
  PRICE_NOT_AVAILABLE: 'items',
  INSUFFICIENT_STOCK: 'items',
  ORDER_NOT_FOUND: null,
  ROUTE_NOT_FOUND: null,
  PAYMENT_WINDOW_CLOSED: null,
  ACTION_NOT_ALLOWED: null,
  INTERNAL_ERROR: null,
  SERVICE_UNAVAILABLE: null,
};

/** Overrides for codes whose API message is not meant for a customer. */
const MESSAGE_FOR_CODE: Partial<Record<ErrorCode, (error: ApiError) => string>> = {
  ACTION_NOT_ALLOWED: () =>
    'This action is no longer available for this order. Its current status is shown below.',
  INTERNAL_ERROR: (error) => `${error.message} Please try again.`,
  SERVICE_UNAVAILABLE: (error) => `${error.message} Please try again.`,
};

interface RequestLine {
  productId: string;
}

/**
 * A request validation issue (zod in the browser, or the API's 422 details) as a customer
 * message. `lines` are the request lines, to name the cart line of an `items.<n>` issue.
 */
export function describeIssue(
  path: readonly PropertyKey[],
  lines: readonly RequestLine[] = [],
): UiError {
  const [head, index, leaf] = path;
  if (head === 'email') return { field: 'email', message: 'Enter a valid email address.' };
  if (head === 'couponCode') {
    return { field: 'couponCode', message: 'Enter a valid coupon code (at most 64 characters).' };
  }
  if (head !== 'items') return { message: 'The order request is invalid.' };
  if (index === undefined) {
    return {
      field: 'items',
      message: `Add between 1 and ${MAX_LINES_PER_ORDER} products to the cart.`,
    };
  }
  const productId = typeof index === 'number' ? lines[index]?.productId : undefined;
  const message = leaf === 'quantity' ? QUANTITY_MESSAGE : DUPLICATE_MESSAGE;
  return productId === undefined
    ? { field: 'items', message }
    : { field: 'items', productId, message };
}

/** Drops repeated messages (two issues on one line read as one). */
export function uniqueErrors(errors: readonly UiError[]): UiError[] {
  const seen = new Set<string>();
  return errors.filter((error) => {
    const key = JSON.stringify([error.field, error.productId, error.message]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

const apiIssuesSchema = z.array(z.object({ path: z.string(), message: z.string() }));

/** The API joins zod paths with "." (items.1.quantity); array indexes become numbers again. */
function apiIssuePaths(details: ErrorDetails | undefined): PropertyKey[][] {
  const parsed = apiIssuesSchema.safeParse(details?.issues);
  if (!parsed.success) return [];
  return parsed.data.map((issue) =>
    issue.path.split('.').map((segment) => (/^\d+$/.test(segment) ? Number(segment) : segment)),
  );
}

function productIdsIn(details: ErrorDetails | undefined): string[] {
  const one = details?.productId;
  const many = details?.productIds;
  if (typeof one === 'string') return [one];
  if (Array.isArray(many)) return many.filter((id): id is string => typeof id === 'string');
  return [];
}

function describeCatalogueError(error: ApiError, code: ErrorCode): UiError[] {
  const message = MESSAGE_FOR_CODE[code]?.(error) ?? error.message;
  const field = FIELD_FOR_CODE[code];
  if (field === null) return [{ message }];
  const productIds = field === 'items' ? productIdsIn(error.details) : [];
  if (productIds.length === 0) return [{ field, message }];
  return productIds.map((productId) => ({ field, productId, message }));
}

/**
 * Turns any error from an API call into messages for the customer (section 9, OQ-1). The API's
 * human-readable reason is kept, so the customer sees, for example, which category a coupon
 * needs. `lines` are the lines of the request that failed.
 */
export function describeError(error: unknown, lines: readonly RequestLine[] = []): UiError[] {
  if (!(error instanceof ApiError)) return [{ message: GENERIC_MESSAGE }];
  switch (error.code) {
    case 'NETWORK_ERROR':
      return [{ message: 'Cannot reach the server. Check your connection and try again.' }];
    case 'UNEXPECTED_RESPONSE':
      return [
        {
          message: `The server returned an unexpected response (HTTP ${error.status}). Please try again.`,
        },
      ];
    case 'VALIDATION_FAILED': {
      const paths = apiIssuePaths(error.details);
      if (paths.length === 0) return [{ message: error.message }];
      return uniqueErrors(paths.map((path) => describeIssue(path, lines)));
    }
    default:
      return describeCatalogueError(error, error.code);
  }
}
