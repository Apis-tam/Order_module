import { ERROR_CATALOGUE, type ErrorCode } from '@fena/shared';
import { describe, expect, it } from 'vitest';
import { ApiError } from '../src/api/client';
import { describeError } from '../src/domain/error-messages';

const OQ1_REASON = 'Coupon TECH20 applies only to electronics products, and this order has none.';

describe('API errors shown to the customer (section 9, OQ-1)', () => {
  it('AC-3-6 AC-3-13 a category coupon without eligible items shows the reason from the API next to the coupon field', () => {
    const error = new ApiError(422, 'COUPON_NOT_APPLICABLE', OQ1_REASON, {
      couponCode: 'TECH20',
      couponCategory: 'electronics',
    });
    expect(describeError(error)).toEqual([{ field: 'couponCode', message: OQ1_REASON }]);
  });

  it.each([
    ['COUPON_INVALID', 'couponCode'],
    ['COUPON_EXPIRED', 'couponCode'],
    ['COUPON_UNAVAILABLE', 'couponCode'],
    ['CUSTOMER_NOT_FOUND', 'email'],
    ['UNSUPPORTED_DELIVERY_COUNTRY', 'email'],
  ] as const)('%s is shown next to the %s field with the message from the API', (code, field) => {
    const error = new ApiError(ERROR_CATALOGUE[code].httpStatus, code, 'Reason from the API.');
    expect(describeError(error)).toEqual([{ field, message: 'Reason from the API.' }]);
  });

  it('AC-1-7 AC-1-11 stock and price errors point at the cart line named by the API', () => {
    expect(
      describeError(
        new ApiError(409, 'INSUFFICIENT_STOCK', 'Not enough stock for Oak desk.', {
          productId: 'desk',
        }),
      ),
    ).toEqual([{ field: 'items', productId: 'desk', message: 'Not enough stock for Oak desk.' }]);
    expect(
      describeError(
        new ApiError(422, 'PRODUCT_NOT_FOUND', 'One or more products do not exist.', {
          productIds: ['a', 'b'],
        }),
      ),
    ).toEqual([
      { field: 'items', productId: 'a', message: 'One or more products do not exist.' },
      { field: 'items', productId: 'b', message: 'One or more products do not exist.' },
    ]);
  });

  it('AC-1-6 AC-2-2 a 422 with validation issues is mapped to the fields and cart lines of the request', () => {
    const error = new ApiError(422, 'VALIDATION_FAILED', 'The request is invalid.', {
      issues: [
        { path: 'email', message: 'Invalid email address' },
        { path: 'items.1.productId', message: 'Duplicate product desk: use one line per product.' },
      ],
    });
    const items = [{ productId: 'desk' }, { productId: 'desk' }];
    expect(describeError(error, items)).toEqual([
      { field: 'email', message: 'Enter a valid email address.' },
      {
        field: 'items',
        productId: 'desk',
        message: 'This product appears more than once. Use one line per product.',
      },
    ]);
  });

  it('AC-14-8 a 409 on an order action gets a page-level message', () => {
    const closed = new ApiError(
      409,
      'PAYMENT_WINDOW_CLOSED',
      'The payment window for this order has closed.',
    );
    expect(describeError(closed)).toEqual([
      { message: 'The payment window for this order has closed.' },
    ]);
    const notAllowed = new ApiError(
      409,
      'ACTION_NOT_ALLOWED',
      'This action is not available for an order with payment status paid.',
    );
    expect(describeError(notAllowed)).toEqual([
      {
        message:
          'This action is no longer available for this order. Its current status is shown below.',
      },
    ]);
  });

  it('network failures, unexpected responses and other errors get a plain message', () => {
    expect(describeError(new ApiError(0, 'NETWORK_ERROR', 'fetch failed'))).toEqual([
      { message: 'Cannot reach the server. Check your connection and try again.' },
    ]);
    expect(describeError(new ApiError(502, 'UNEXPECTED_RESPONSE', 'Bad gateway'))).toEqual([
      { message: 'The server returned an unexpected response (HTTP 502). Please try again.' },
    ]);
    expect(
      describeError(new ApiError(500, 'INTERNAL_ERROR', 'An unexpected error occurred.')),
    ).toEqual([{ message: 'An unexpected error occurred. Please try again.' }]);
    expect(describeError(new TypeError('boom'))).toEqual([
      { message: 'Something went wrong. Please try again.' },
    ]);
  });

  it('every code in the error catalogue produces a non-empty message', () => {
    for (const code of Object.keys(ERROR_CATALOGUE) as ErrorCode[]) {
      const error = new ApiError(
        ERROR_CATALOGUE[code].httpStatus,
        code,
        ERROR_CATALOGUE[code].message,
      );
      for (const uiError of describeError(error)) expect(uiError.message).not.toBe('');
    }
  });
});
