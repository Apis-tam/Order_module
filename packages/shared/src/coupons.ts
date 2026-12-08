import type { ProductCategory } from './domain';
import { DomainError } from './errors';

/** A coupon as the Orders module sees it; the percentage is held in basis points. */
export interface Coupon {
  code: string;
  expired: boolean;
  discountBp: number;
  category: ProductCategory;
}

/** Section 7 step 3 and P4: a category coupon applies only to lines of the same category. */
export function isLineEligible(
  couponCategory: ProductCategory,
  productCategory: ProductCategory,
): boolean {
  return couponCategory === null || couponCategory === productCategory;
}

/**
 * A5 and OQ-1. The coupon was found for this customer; it must not be expired, and a category
 * coupon needs at least one line of its category.
 */
export function assertCouponApplicable(
  coupon: Coupon,
  lineCategories: readonly ProductCategory[],
): void {
  if (coupon.expired) {
    throw new DomainError('COUPON_EXPIRED', `Coupon ${coupon.code} has expired.`, {
      couponCode: coupon.code,
    });
  }
  const category = coupon.category;
  if (category !== null && !lineCategories.some((c) => isLineEligible(category, c))) {
    throw new DomainError(
      'COUPON_NOT_APPLICABLE',
      `Coupon ${coupon.code} applies only to ${category} products, and this order has none.`,
      { couponCode: coupon.code, couponCategory: category },
    );
  }
}
