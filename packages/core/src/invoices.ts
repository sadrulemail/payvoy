import type { JsonObject } from './canonical.js';
import { EU_COUNTRIES, formatMoney, portion, roundCents } from './currencies.js';

/** Someone on a business document. */
export interface Party {
  name: string;
  country: string;
  address: string | null;
  taxId: string | null;
  email: string | null;
}

export interface InvoiceLine {
  description: string;
  quantity: number;
  /** Net price of one unit, in millionths. */
  unitPrice: number;
  /** Value added or sales tax, in per cent. */
  taxRate: number;
}

/** Why no tax is charged, with the code European e-invoices use for it. */
export const TAX_TREATMENTS = {
  standard: { label: 'Tax as stated per line', category: 'S', reason: null },
  reverse_charge: {
    label: 'Reverse charge: the customer accounts for the tax',
    category: 'AE',
    reason: 'VATEX-EU-AE',
  },
  export: { label: 'Export: no tax charged', category: 'G', reason: 'VATEX-EU-G' },
  outside: { label: 'Outside the scope of tax', category: 'O', reason: 'VATEX-EU-O' },
} as const;
export type TaxTreatment = keyof typeof TAX_TREATMENTS;
export const TAX_TREATMENT_CODES = Object.keys(TAX_TREATMENTS) as TaxTreatment[];

export interface InvoiceDocument {
  number: string;
  issuedOn: string;
  dueOn: string;
  currency: string;
  seller: Party;
  buyer: Party;
  lines: InvoiceLine[];
  taxTreatment: TaxTreatment;
  /** The customer's purchase order or contact, which many accounting teams insist on. */
  reference: string | null;
  notes: string | null;
  discount: { percent: number; until: string } | null;
  totals: InvoiceTotals;
}

export interface InvoiceTotals {
  net: number;
  tax: number;
  total: number;
  taxes: { rate: number; net: number; tax: number }[];
}

export const lineNet = (line: InvoiceLine): number => roundCents(line.quantity * line.unitPrice);

/** Tax is worked out on the sum per rate, not per line, as EN 16931 asks, so totals match other systems to the cent. */
export function invoiceTotals(lines: readonly InvoiceLine[]): InvoiceTotals {
  const byRate = new Map<number, number>();
  for (const line of lines) byRate.set(line.taxRate, (byRate.get(line.taxRate) ?? 0) + lineNet(line));
  const taxes = [...byRate]
    .sort(([a], [b]) => b - a)
    .map(([rate, net]) => ({ rate, net, tax: roundCents((net * rate) / 100) }));
  const net = taxes.reduce((sum, entry) => sum + entry.net, 0);
  const tax = taxes.reduce((sum, entry) => sum + entry.tax, 0);
  return { net, tax, total: net + tax, taxes };
}

/** What is due when the early payment discount applies, rounded the way the contract rounds it. */
export const discountedAmount = (amount: number, discountBps: number): number =>
  amount - portion(amount, discountBps);

/** The treatment most invoices between two countries need. A suggestion, not tax advice. */
export function suggestTreatment(seller: string, buyer: string): TaxTreatment {
  if (seller === buyer) return 'standard';
  if (EU_COUNTRIES.has(seller) && EU_COUNTRIES.has(buyer)) return 'reverse_charge';
  return 'export';
}

/** The invoice as plain data, ready to be sealed. */
export const invoiceFields = (document: InvoiceDocument): JsonObject => document as unknown as JsonObject;

export const INVOICE_FIELD_LABELS: Record<string, string> = {
  number: 'Invoice number',
  issuedOn: 'Issue date',
  dueOn: 'Due date',
  currency: 'Currency',
  seller: 'Seller',
  buyer: 'Customer',
  lines: 'Lines',
  taxTreatment: 'Tax treatment',
  reference: 'Purchase order',
  notes: 'Notes',
  discount: 'Early payment discount',
  totals: 'Totals',
};

export const describeTotals = (document: Pick<InvoiceDocument, 'currency' | 'totals'>): string =>
  formatMoney(document.totals.total, document.currency);
