import { formatMoney, type QuoteDto } from '@fena/shared';
import { categoryLabel, formatRate } from '../domain/labels';

type Pricing = Pick<QuoteDto, 'currency' | 'vatRateBp' | 'coupon' | 'lines' | 'totals'>;

/** BR-6, AC-6-1: lines and totals of a price review or an order, in the order currency. */
export function PriceBreakdown({ pricing }: { pricing: Pricing }) {
  const { currency, coupon, totals } = pricing;
  const money = (minor: number) => formatMoney(minor, currency);
  const couponText =
    coupon === null
      ? ''
      : ` (${coupon.code}, ${coupon.discountPercentage}%${
          coupon.category === null ? '' : `, ${categoryLabel(coupon.category).toLowerCase()} only`
        })`;
  return (
    <div className="price-breakdown">
      <table className="responsive-table">
        <thead>
          <tr>
            <th scope="col">Product</th>
            <th scope="col" className="num">
              Unit price
            </th>
            <th scope="col" className="num">
              Qty
            </th>
            <th scope="col" className="num">
              Subtotal
            </th>
            <th scope="col" className="num">
              Discount
            </th>
            <th scope="col" className="num">
              VAT
            </th>
            <th scope="col" className="num">
              Line total
            </th>
          </tr>
        </thead>
        <tbody>
          {pricing.lines.map((line) => (
            <tr key={line.productId}>
              <td data-label="Product">{line.productName}</td>
              <td data-label="Unit price" className="num">
                {money(line.unitPriceMinor)}
              </td>
              <td data-label="Qty" className="num">
                {line.quantity}
              </td>
              <td data-label="Subtotal" className="num">
                {money(line.subtotalMinor)}
              </td>
              <td data-label="Discount" className="num">
                {line.discountMinor === 0 ? '–' : `−${money(line.discountMinor)}`}
              </td>
              <td data-label="VAT" className="num">
                {money(line.vatMinor)}
              </td>
              <td data-label="Line total" className="num">
                {money(line.totalMinor)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <dl className="totals">
        <dt>Subtotal (ex VAT)</dt>
        <dd>{money(totals.subtotalMinor)}</dd>
        <dt>Discount{couponText}</dt>
        <dd>
          {totals.discountTotalMinor === 0 ? money(0) : `−${money(totals.discountTotalMinor)}`}
        </dd>
        <dt>VAT ({formatRate(pricing.vatRateBp)})</dt>
        <dd data-testid="vat-total">{money(totals.vatTotalMinor)}</dd>
        <dt className="grand-total">Total payable</dt>
        <dd className="grand-total" data-testid="total-payable">
          {money(totals.totalMinor)}
        </dd>
      </dl>
    </div>
  );
}
