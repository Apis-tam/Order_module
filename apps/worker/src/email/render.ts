import {
  basisPointsToPercentage,
  formatMoney,
  type Country,
  type Currency,
  type OrderTotals,
  type PricedLine,
} from '@fena/shared';

/** What the confirmation email shows (AC-10-1): the order as it was priced and paid. */
export interface ConfirmationEmailData {
  orderId: string;
  customerName: string;
  currency: Currency;
  deliveryCountry: Country;
  vatRateBp: number;
  couponCode: string | null;
  lines: readonly PricedLine[];
  totals: OrderTotals;
}

export interface EmailContent {
  subject: string;
  text: string;
  html: string;
}

const HTML_ESCAPES: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => HTML_ESCAPES[char] ?? char);
}

/** Label/value rows shared by the text and the HTML version, so both show the same figures. */
function summaryRows(data: ConfirmationEmailData): [string, string][] {
  const money = (amount: number) => formatMoney(amount, data.currency);
  const { totals } = data;
  const discount =
    totals.discountTotalMinor === 0 ? money(0) : `-${money(totals.discountTotalMinor)}`;
  return [
    ['Subtotal', money(totals.subtotalMinor)],
    [data.couponCode === null ? 'Discount' : `Discount (${data.couponCode})`, discount],
    [`VAT (${basisPointsToPercentage(data.vatRateBp)}%)`, money(totals.vatTotalMinor)],
    ['Total paid', money(totals.totalMinor)],
  ];
}

function textLine(line: PricedLine, currency: Currency): string {
  const money = (amount: number) => formatMoney(amount, currency);
  const discount = line.discountMinor === 0 ? '' : `, discount -${money(line.discountMinor)}`;
  return (
    `- ${line.productName}: ${line.quantity} x ${money(line.unitPriceMinor)} = ` +
    `${money(line.subtotalMinor)}${discount}, VAT ${money(line.vatMinor)}, ` +
    `line total ${money(line.totalMinor)}`
  );
}

function renderText(data: ConfirmationEmailData): string {
  return [
    `Hello ${data.customerName},`,
    '',
    'Thank you for your order. Your payment has been received.',
    '',
    `Order ID: ${data.orderId}`,
    `Currency: ${data.currency}`,
    `Delivery country: ${data.deliveryCountry}`,
    '',
    'Items:',
    ...data.lines.map((line) => textLine(line, data.currency)),
    '',
    ...summaryRows(data).map(([label, value]) => `${label}: ${value}`),
    '',
  ].join('\n');
}

function htmlLine(line: PricedLine, currency: Currency): string {
  const cells = [
    escapeHtml(line.productName),
    String(line.quantity),
    formatMoney(line.unitPriceMinor, currency),
    line.discountMinor === 0 ? '' : `-${formatMoney(line.discountMinor, currency)}`,
    formatMoney(line.vatMinor, currency),
    formatMoney(line.totalMinor, currency),
  ];
  return `<tr>${cells.map((cell) => `<td>${cell}</td>`).join('')}</tr>`;
}

function renderHtml(data: ConfirmationEmailData): string {
  const header = ['Product', 'Quantity', 'Unit price', 'Discount', 'VAT', 'Line total'];
  const summary = summaryRows(data)
    .map(([label, value]) => `<tr><th colspan="5">${escapeHtml(label)}</th><td>${value}</td></tr>`)
    .join('');
  return [
    '<!doctype html><html><body>',
    `<p>Hello ${escapeHtml(data.customerName)},</p>`,
    '<p>Thank you for your order. Your payment has been received.</p>',
    `<p>Order ID: ${data.orderId}<br>Currency: ${data.currency}<br>Delivery country: ${data.deliveryCountry}</p>`,
    '<table border="1" cellpadding="4" cellspacing="0">',
    `<tr>${header.map((title) => `<th>${title}</th>`).join('')}</tr>`,
    ...data.lines.map((line) => htmlLine(line, data.currency)),
    summary,
    '</table>',
    '</body></html>',
  ].join('\n');
}

/** BR-10: the order confirmation email, as plain text and simple HTML. */
export function renderOrderConfirmation(data: ConfirmationEmailData): EmailContent {
  return {
    subject: `Order confirmed: ${data.orderId}`,
    text: renderText(data),
    html: renderHtml(data),
  };
}
