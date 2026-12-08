import { describe, expect, it } from 'vitest';
import { renderOrderConfirmation, type ConfirmationEmailData } from '../src/email/render';

// Two lines of the worked example of requirements 7.1 (illustrative data).
const hub = {
  productId: 'usb-hub',
  productName: 'USB-C hub & cable',
  category: 'electronics',
  unitPriceMinor: 2499,
  quantity: 2,
  subtotalMinor: 4998,
  discountMinor: 0,
  taxableMinor: 4998,
  vatMinor: 1000,
  totalMinor: 5998,
} as const;

const data: ConfirmationEmailData = {
  orderId: '0b6f1c64-3c1f-4a59-9a7e-2b1f4c0f9e11',
  customerName: 'Anna <Smith>',
  currency: 'GBP',
  deliveryCountry: 'GB',
  vatRateBp: 2000,
  couponCode: 'FURN15',
  lines: [
    {
      productId: 'oak-desk',
      productName: 'Oak desk',
      category: 'furniture',
      unitPriceMinor: 12995,
      quantity: 2,
      subtotalMinor: 25990,
      discountMinor: 3899,
      taxableMinor: 22091,
      vatMinor: 4418,
      totalMinor: 26509,
    },
    hub,
  ],
  totals: {
    subtotalMinor: 30988,
    discountTotalMinor: 3899,
    taxableTotalMinor: 27089,
    vatTotalMinor: 5418,
    totalMinor: 32507,
  },
};

describe('renderOrderConfirmation (AC-10-1 content)', () => {
  const email = renderOrderConfirmation(data);

  it('names the order in the subject', () => {
    expect(email.subject).toBe(`Order confirmed: ${data.orderId}`);
  });

  it('plain text has the order id, currency, delivery country, lines, discount, VAT and total', () => {
    expect(email.text).toContain(`Order ID: ${data.orderId}`);
    expect(email.text).toContain('Currency: GBP');
    expect(email.text).toContain('Delivery country: GB');
    expect(email.text).toContain('Oak desk: 2 x £129.95 = £259.90, discount -£38.99, VAT £44.18');
    expect(email.text).toContain('line total £265.09');
    expect(email.text).toContain('USB-C hub & cable: 2 x £24.99 = £49.98, VAT £10.00');
    expect(email.text).toContain('Subtotal: £309.88');
    expect(email.text).toContain('Discount (FURN15): -£38.99');
    expect(email.text).toContain('VAT (20%): £54.18');
    expect(email.text).toContain('Total paid: £325.07');
  });

  it('HTML has the same figures and escapes shop data', () => {
    for (const figure of [
      '£129.95',
      '£265.09',
      '-£38.99',
      '£54.18',
      '£325.07',
      'GBP',
      'Delivery country: GB',
    ]) {
      expect(email.html).toContain(figure);
    }
    expect(email.html).toContain('USB-C hub &amp; cable');
    expect(email.html).toContain('Anna &lt;Smith&gt;');
    expect(email.html).not.toContain('<Smith>');
  });

  it('shows a zero discount without a coupon code', () => {
    const plain = renderOrderConfirmation({
      ...data,
      couponCode: null,
      lines: [hub],
      totals: { ...data.totals, discountTotalMinor: 0 },
    });
    expect(plain.text).toContain('Discount: £0.00');
    expect(plain.text).not.toContain('discount -');
  });
});
