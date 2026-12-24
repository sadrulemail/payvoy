import { fromMicro, roundCents, toMicro } from './currencies.js';
import {
  invoiceTotals,
  lineNet,
  TAX_TREATMENTS,
  type InvoiceDocument,
  type InvoiceLine,
  type Party,
} from './invoices.js';
import { allXml, findXml, readXml, tag, writeXml, XmlError, xmlText, type XmlNode } from './xml.js';

/**
 * Invoices as UBL 2.1 with the EN 16931 data model, the format Peppol carries and most European mandates accept.
 * The payment instructions name the invoice's own pay address, so an accounting system can match the money by itself.
 */
const PEPPOL_PROFILE = 'urn:fdc:peppol.eu:2017:poacc:billing:01:1.0';
const CUSTOMIZATION = 'urn:cen.eu:en16931:2017#compliant#urn:fdc:peppol.eu:2017:poacc:billing:3.0';

const amount = (micro: number) => fromMicro(roundCents(micro)).toFixed(2);

export interface UblPayment {
  /** CAIP-10 account the money goes to: `eip155:<chain>:<address>`. */
  account: string;
  coin: string;
}

const party = (role: string, who: Party) =>
  tag(
    `cac:Accounting${role}Party`,
    tag(
      'cac:Party',
      who.email && tag('cbc:EndpointID', { schemeID: 'EM' }, who.email),
      tag('cac:PartyName', tag('cbc:Name', who.name)),
      tag(
        'cac:PostalAddress',
        who.address && tag('cbc:StreetName', who.address),
        tag('cac:Country', tag('cbc:IdentificationCode', who.country)),
      ),
      who.taxId &&
        tag(
          'cac:PartyTaxScheme',
          tag('cbc:CompanyID', who.taxId),
          tag('cac:TaxScheme', tag('cbc:ID', 'VAT')),
        ),
      tag('cac:PartyLegalEntity', tag('cbc:RegistrationName', who.name)),
    ),
  );

export function writeUbl(document: InvoiceDocument, payment: UblPayment): string {
  const { currency, totals } = document;
  const money = (name: string, micro: number) => tag(name, { currencyID: currency }, amount(micro));
  const treatment = TAX_TREATMENTS[document.taxTreatment];
  const category = (name: string, rate: number, withReason: boolean) => {
    // A rate of zero needs a reason; a normal rate is category S whatever the rest of the invoice says.
    const code = rate > 0 ? 'S' : treatment.category === 'S' ? 'Z' : treatment.category;
    return tag(
      name,
      tag('cbc:ID', code),
      code !== 'O' && tag('cbc:Percent', rate),
      withReason && rate === 0 && treatment.reason && tag('cbc:TaxExemptionReasonCode', treatment.reason),
      tag('cac:TaxScheme', tag('cbc:ID', 'VAT')),
    );
  };
  return writeXml(
    tag(
      'Invoice',
      {
        xmlns: 'urn:oasis:names:specification:ubl:schema:xsd:Invoice-2',
        'xmlns:cac': 'urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2',
        'xmlns:cbc': 'urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2',
      },
      tag('cbc:CustomizationID', CUSTOMIZATION),
      tag('cbc:ProfileID', PEPPOL_PROFILE),
      tag('cbc:ID', document.number),
      tag('cbc:IssueDate', document.issuedOn),
      tag('cbc:DueDate', document.dueOn),
      tag('cbc:InvoiceTypeCode', '380'),
      document.notes && tag('cbc:Note', document.notes),
      tag('cbc:DocumentCurrencyCode', currency),
      tag('cbc:BuyerReference', document.reference ?? document.number),
      party('Supplier', document.seller),
      party('Customer', document.buyer),
      tag(
        'cac:PaymentMeans',
        tag('cbc:PaymentMeansCode', { name: `Stablecoin transfer (${payment.coin})` }, '1'),
        tag('cbc:PaymentID', document.number),
        tag('cac:PayeeFinancialAccount', tag('cbc:ID', payment.account)),
      ),
      document.discount &&
        tag(
          'cac:PaymentTerms',
          tag('cbc:Note', `${document.discount.percent}% discount if paid by ${document.discount.until}`),
        ),
      tag(
        'cac:TaxTotal',
        money('cbc:TaxAmount', totals.tax),
        totals.taxes.map((entry) =>
          tag(
            'cac:TaxSubtotal',
            money('cbc:TaxableAmount', entry.net),
            money('cbc:TaxAmount', entry.tax),
            category('cac:TaxCategory', entry.rate, true),
          ),
        ),
      ),
      tag(
        'cac:LegalMonetaryTotal',
        money('cbc:LineExtensionAmount', totals.net),
        money('cbc:TaxExclusiveAmount', totals.net),
        money('cbc:TaxInclusiveAmount', totals.total),
        money('cbc:PayableAmount', totals.total),
      ),
      document.lines.map((line, index) =>
        tag(
          'cac:InvoiceLine',
          tag('cbc:ID', index + 1),
          tag('cbc:InvoicedQuantity', { unitCode: 'C62' }, line.quantity),
          money('cbc:LineExtensionAmount', lineNet(line)),
          tag(
            'cac:Item',
            tag('cbc:Name', line.description),
            category('cac:ClassifiedTaxCategory', line.taxRate, false),
          ),
          tag('cac:Price', tag('cbc:PriceAmount', { currencyID: currency }, fromMicro(line.unitPrice))),
        ),
      ),
    ),
  );
}

export interface ImportedInvoice {
  document: InvoiceDocument;
  /** Where the sender wants the money, if the file names a wallet address. */
  payTo: string | null;
  /** The total as written in the file. It is what gets paid, whatever the lines add up to. */
  payable: number;
  warnings: string[];
}

function readParty(node: XmlNode | undefined): Party {
  const inner = findXml(node, 'Party');
  const address = findXml(inner, 'PostalAddress');
  return {
    name:
      xmlText(inner, 'PartyLegalEntity/RegistrationName') ?? xmlText(inner, 'PartyName/Name') ?? 'Unnamed',
    country: (xmlText(address, 'Country/IdentificationCode') ?? '').toUpperCase().slice(0, 2),
    address:
      ['StreetName', 'AdditionalStreetName', 'PostalZone', 'CityName']
        .map((name) => xmlText(address, name))
        .filter(Boolean)
        .join(', ') || null,
    taxId: xmlText(inner, 'PartyTaxScheme/CompanyID'),
    email:
      xmlText(inner, 'Contact/ElectronicMail') ??
      (xmlText(inner, 'EndpointID')?.includes('@') ? xmlText(inner, 'EndpointID') : null),
  };
}

const decimal = (text: string | null): number => {
  const value = Number(text ?? 0);
  if (!Number.isFinite(value)) throw new XmlError('The file has an amount that is not a number.');
  return value;
};

/** Reads an invoice another system sent. Any UBL 2.1 invoice works, not only ones Payvoy wrote. */
export function readUbl(source: string): ImportedInvoice {
  const root = readXml(source);
  if (root.name !== 'Invoice') throw new XmlError('This is not a UBL invoice.');
  const lines: InvoiceLine[] = allXml(root, 'InvoiceLine').map((line) => {
    const base = decimal(xmlText(line, 'Price/BaseQuantity')) || 1;
    return {
      description: xmlText(line, 'Item/Name') ?? xmlText(line, 'Item/Description') ?? 'Item',
      quantity: decimal(xmlText(line, 'InvoicedQuantity')) || 1,
      unitPrice: toMicro(decimal(xmlText(line, 'Price/PriceAmount')) / base),
      taxRate: decimal(xmlText(line, 'Item/ClassifiedTaxCategory/Percent')),
    };
  });
  const payable = toMicro(decimal(xmlText(root, 'LegalMonetaryTotal/PayableAmount')));
  if (!lines.length || payable <= 0) throw new XmlError('The invoice has no lines or nothing to pay.');
  const totals = invoiceTotals(lines);
  const account = xmlText(root, 'PaymentMeans/PayeeFinancialAccount/ID');
  const categories = allXml(findXml(root, 'TaxTotal'), 'TaxSubtotal').map((entry) =>
    xmlText(entry, 'TaxCategory/ID'),
  );
  const treatment = (['reverse_charge', 'export', 'outside'] as const).find((key) =>
    categories.includes(TAX_TREATMENTS[key].category),
  );
  const issuedOn = xmlText(root, 'IssueDate') ?? '';
  const warnings: string[] = [];
  if (Math.abs(totals.total - payable) > 10_000) {
    warnings.push('The lines do not add up to the total in the file. The total in the file is used.');
  }
  return {
    document: {
      number: xmlText(root, 'ID') ?? '',
      issuedOn,
      dueOn: xmlText(root, 'DueDate') ?? xmlText(root, 'PaymentMeans/PaymentDueDate') ?? issuedOn,
      currency: xmlText(root, 'DocumentCurrencyCode') ?? '',
      seller: readParty(findXml(root, 'AccountingSupplierParty')),
      buyer: readParty(findXml(root, 'AccountingCustomerParty')),
      lines,
      taxTreatment: treatment ?? 'standard',
      reference: xmlText(root, 'BuyerReference') ?? xmlText(root, 'OrderReference/ID'),
      notes: xmlText(root, 'Note'),
      discount: null,
      totals,
    },
    payTo: account?.match(/0x[0-9a-fA-F]{40}/)?.[0] ?? null,
    payable,
    warnings,
  };
}
