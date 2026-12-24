import { fromMicro, toMicro } from './currencies.js';
import { allXml, findXml, readXml, tag, writeXml, XmlError, xmlText } from './xml.js';

/** Up to five decimals, the most ISO 20022 allows; two when that is exact. */
const amount = (micro: number) => {
  const value = fromMicro(Math.abs(micro));
  const two = value.toFixed(2);
  return Number(two) === value ? two : value.toFixed(5).replace(/0+$/, '');
};
const max = (text: string, length: number) => text.slice(0, length);

export interface StatementEntry {
  /** Unique within the statement. */
  id: string;
  at: string;
  /** Millionths; negative for money that left. */
  amount: number;
  counterparty: string | null;
  reference: string | null;
  /** What it was for: an invoice number, a pay run, a conversion. */
  details: string;
  kind: string;
  txHash: string;
  blockNumber: number;
}

export interface Statement {
  id: string;
  createdAt: string;
  from: string;
  to: string;
  owner: string;
  address: string;
  currency: string;
  opening: number;
  closing: number;
  entries: StatementEntry[];
}

/**
 * An account statement as camt.053.001.08, the version banks and accounting systems exchange today. Account numbers may
 * have 34 characters there and a wallet address has 42, so the address goes in the proxy field.
 */
export function writeCamt053(statement: Statement): string {
  const { currency } = statement;
  const balance = (code: string, micro: number, at: string) =>
    tag(
      'Bal',
      tag('Tp', tag('CdOrPrtry', tag('Cd', code))),
      tag('Amt', { Ccy: currency }, amount(micro)),
      tag('CdtDbtInd', micro < 0 ? 'DBIT' : 'CRDT'),
      tag('Dt', tag('DtTm', at)),
    );
  return writeXml(
    tag(
      'Document',
      { xmlns: 'urn:iso:std:iso:20022:tech:xsd:camt.053.001.08' },
      tag(
        'BkToCstmrStmt',
        tag('GrpHdr', tag('MsgId', max(statement.id, 35)), tag('CreDtTm', statement.createdAt)),
        tag(
          'Stmt',
          tag('Id', max(statement.id, 35)),
          tag('CreDtTm', statement.createdAt),
          tag('FrToDt', tag('FrDtTm', statement.from), tag('ToDtTm', statement.to)),
          tag(
            'Acct',
            tag('Id', tag('Othr', tag('Id', `${statement.address.slice(2, 26)}-${currency}`))),
            tag('Ccy', currency),
            tag('Prxy', tag('Tp', tag('Prtry', 'EVM address')), tag('Id', statement.address)),
            tag('Ownr', tag('Nm', max(statement.owner, 140))),
          ),
          balance('OPBD', statement.opening, statement.from),
          balance('CLBD', statement.closing, statement.to),
          statement.entries.map((entry) => {
            const incoming = entry.amount >= 0;
            return tag(
              'Ntry',
              tag('NtryRef', max(entry.id, 35)),
              tag('Amt', { Ccy: currency }, amount(entry.amount)),
              tag('CdtDbtInd', incoming ? 'CRDT' : 'DBIT'),
              tag('Sts', tag('Cd', 'BOOK')),
              tag('BookgDt', tag('DtTm', entry.at)),
              tag('ValDt', tag('DtTm', entry.at)),
              tag('BkTxCd', tag('Prtry', tag('Cd', max(entry.kind, 35)), tag('Issr', 'Payvoy'))),
              tag(
                'NtryDtls',
                tag(
                  'TxDtls',
                  tag('Refs', tag('EndToEndId', max(entry.reference ?? 'NOTPROVIDED', 35))),
                  tag('Amt', { Ccy: currency }, amount(entry.amount)),
                  tag('CdtDbtInd', incoming ? 'CRDT' : 'DBIT'),
                  entry.counterparty &&
                    tag(
                      'RltdPties',
                      tag(incoming ? 'Dbtr' : 'Cdtr', tag('Pty', tag('Nm', max(entry.counterparty, 140)))),
                    ),
                  tag('RmtInf', tag('Ustrd', max(entry.details, 140))),
                  tag('AddtlTxInf', `Transaction ${entry.txHash}, block ${entry.blockNumber}`),
                ),
              ),
            );
          }),
        ),
      ),
    ),
  );
}

export interface PaymentInstruction {
  endToEndId: string | null;
  amount: number;
  currency: string;
  name: string;
  country: string | null;
  /** Wallet address, if the file has one. */
  address: string | null;
  details: string | null;
  executeOn: string | null;
}

/** Reads a payment file as accounting systems send it to banks (pain.001, versions 03 to 12). */
export function readPain001(source: string): PaymentInstruction[] {
  const root = readXml(source);
  const file = findXml(root, 'CstmrCdtTrfInitn');
  if (root.name !== 'Document' || !file) throw new XmlError('This is not a pain.001 payment file.');
  const out: PaymentInstruction[] = [];
  for (const batch of allXml(file, 'PmtInf')) {
    const executeOn = xmlText(batch, 'ReqdExctnDt/Dt') ?? xmlText(batch, 'ReqdExctnDt');
    for (const entry of allXml(batch, 'CdtTrfTxInf')) {
      const node = findXml(entry, 'Amt/InstdAmt') ?? findXml(entry, 'Amt/EqvtAmt/Amt');
      const value = Number(node?.text);
      if (!node || !Number.isFinite(value) || value <= 0)
        throw new XmlError('A payment in the file has no amount.');
      const account =
        xmlText(entry, 'CdtrAcct/Prxy/Id') ??
        xmlText(entry, 'CdtrAcct/Id/Othr/Id') ??
        xmlText(entry, 'CdtrAcct/Id/IBAN');
      out.push({
        endToEndId: xmlText(entry, 'PmtId/EndToEndId'),
        amount: toMicro(value),
        currency: node.attributes.Ccy ?? '',
        name: xmlText(entry, 'Cdtr/Nm') ?? 'Unnamed',
        country: xmlText(entry, 'Cdtr/PstlAdr/Ctry'),
        address: account?.match(/0x[0-9a-fA-F]{40}/)?.[0] ?? null,
        details: xmlText(entry, 'RmtInf/Ustrd'),
        executeOn: executeOn?.slice(0, 10) ?? null,
      });
    }
  }
  if (!out.length) throw new XmlError('The file has no payments.');
  return out;
}
