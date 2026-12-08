/**
 * Error codes shared by the API and the UI (OQ-1). The API sends the code, the HTTP status
 * and a human-readable message; the UI branches on the code and shows the message.
 */
interface ErrorDefinition {
  readonly httpStatus: 404 | 409 | 422 | 500 | 503;
  readonly message: string;
}

export const ERROR_CATALOGUE = {
  VALIDATION_FAILED: { httpStatus: 422, message: 'The request is invalid.' },
  CUSTOMER_NOT_FOUND: { httpStatus: 404, message: 'No customer has this email address.' },
  ORDER_NOT_FOUND: { httpStatus: 404, message: 'The order does not exist.' },
  ROUTE_NOT_FOUND: { httpStatus: 404, message: 'The requested resource does not exist.' },
  PRODUCT_NOT_FOUND: { httpStatus: 422, message: 'One or more products do not exist.' },
  PRICE_NOT_AVAILABLE: {
    httpStatus: 422,
    message: 'A product in the order is not sold in the order currency.',
  },
  UNSUPPORTED_DELIVERY_COUNTRY: {
    httpStatus: 422,
    message: 'Orders are accepted only for delivery to the United Kingdom (GB) or Ireland (IE).',
  },
  UNSUPPORTED_CURRENCY: { httpStatus: 422, message: 'Orders are accepted only in GBP or EUR.' },
  COUPON_INVALID: { httpStatus: 422, message: 'The coupon code is not valid.' },
  COUPON_EXPIRED: { httpStatus: 422, message: 'The coupon has expired.' },
  COUPON_NOT_APPLICABLE: {
    httpStatus: 422,
    message: 'The coupon does not apply to any product in this order.',
  },
  COUPON_UNAVAILABLE: {
    httpStatus: 409,
    message: 'The coupon is reserved by another unpaid order or has already been used.',
  },
  INSUFFICIENT_STOCK: { httpStatus: 409, message: 'Not enough stock for a product in the order.' },
  PAYMENT_WINDOW_CLOSED: {
    httpStatus: 409,
    message: 'The payment window for this order has closed.',
  },
  ACTION_NOT_ALLOWED: {
    httpStatus: 409,
    message: "This action is not available in the order's current status.",
  },
  INTERNAL_ERROR: { httpStatus: 500, message: 'An unexpected error occurred.' },
  SERVICE_UNAVAILABLE: { httpStatus: 503, message: 'The service is temporarily unavailable.' },
} as const satisfies Record<string, ErrorDefinition>;

export type ErrorCode = keyof typeof ERROR_CATALOGUE;

export type ErrorDetails = Readonly<Record<string, unknown>>;

/** A rule violation with a catalogue code. Thrown by pure domain code and by the API. */
export class DomainError extends Error {
  readonly code: ErrorCode;
  readonly details: ErrorDetails | undefined;

  constructor(code: ErrorCode, message?: string, details?: ErrorDetails) {
    super(message ?? ERROR_CATALOGUE[code].message);
    this.name = 'DomainError';
    this.code = code;
    this.details = details;
  }
}

/** The uniform body of every error response. */
export interface ApiErrorBody {
  error: { code: ErrorCode; message: string; details?: ErrorDetails };
}

export function toErrorBody(error: DomainError): ApiErrorBody {
  const body: ApiErrorBody = { error: { code: error.code, message: error.message } };
  if (error.details !== undefined) body.error.details = error.details;
  return body;
}
