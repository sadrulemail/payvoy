import {
  API_SCOPE_CODES,
  BILL_STATUSES,
  CURRENCY_CODES,
  DECISION_CODES,
  INVOICE_STATUSES,
  LEDGER_KINDS,
  MAX_MICRO,
  ORDER_STATUSES,
  TAX_TREATMENT_CODES,
  WEBHOOK_EVENT_CODES,
  type Hex,
} from '@payvoy/core';
import { z } from 'zod';
import { MAX_FILE_BYTES, MAX_FILES } from '../services/escrow.js';

const codes = <T extends string>(values: readonly T[]) => z.enum(values as readonly [T, ...T[]]);
const keysOf = <T extends object>(value: T) => codes(Object.keys(value) as (keyof T & string)[]);

export const idParams = z.object({ id: z.uuid() });
export const pagination = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

export const apiScope = codes(API_SCOPE_CODES);
export const webhookEvent = codes(WEBHOOK_EVENT_CODES);
export const currency = codes(CURRENCY_CODES);
export const decision = codes(DECISION_CODES);
export const taxTreatment = codes(TAX_TREATMENT_CODES);
export const humanRole = z.enum(['admin', 'approver', 'member', 'viewer']);
export const orderStatus = keysOf(ORDER_STATUSES);
export const billStatus = keysOf(BILL_STATUSES);
export const invoiceStatus = keysOf(INVOICE_STATUSES);
export const ledgerKind = keysOf(LEDGER_KINDS);

export const day = z.iso.date();
export const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'must be a month such as 2026-12');
export const country = z.string().regex(/^[A-Z]{2}$/, 'must be a two-letter country code');
/** Kept as typed: a mixed-case address carries a checksum that catches typing errors. */
export const typedAddress = z
  .string()
  .trim()
  .regex(/^0x[0-9a-fA-F]{40}$/, 'must be a 0x-prefixed address');
export const address = typedAddress.transform((value) => value.toLowerCase() as Hex);
export const hash = z
  .string()
  .regex(/^0x[0-9a-fA-F]{64}$/, 'must be 32 bytes in hexadecimal')
  .transform((value) => value.toLowerCase() as Hex);

export const text = (max: number, min = 1) => z.string().trim().min(min).max(max);
export const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((value) => value || null);
/** For changes: leaving a field out keeps it, sending it empty clears it. */
export const clearable = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((value) => value || null)
    .nullable()
    .optional();
export const webAddress = z.url({ protocol: /^https?$/ }).max(300);

/** Money is counted in millionths, like the coins themselves, so no amount is ever rounded on the way. */
const microFrom = (least: number) =>
  z.number().int().min(least).max(MAX_MICRO).describe('Whole number of millionths: 1250000 is 1.25');
export const micro = microFrom(1);
export const microOrZero = microFrom(0);
export const bps = z.number().int().min(0).max(10_000);

/** An exchange names one amount: what is given, or what has to arrive. */
export const exchange = z
  .strictObject({ sell: currency, buy: currency, sellAmount: micro.optional(), buyAmount: micro.optional() })
  .refine((body) => body.sell !== body.buy, { path: ['buy'], error: 'must be another currency' })
  .refine((body) => (body.sellAmount === undefined) !== (body.buyAmount === undefined), {
    path: ['sellAmount'],
    error: 'give exactly one of sellAmount and buyAmount',
  });

export const PASSWORD_MIN_LENGTH = 12;
export const password = z
  .string()
  .min(PASSWORD_MIN_LENGTH, `must have at least ${PASSWORD_MIN_LENGTH} characters`)
  .max(200);

/** Forms send an empty field when somebody leaves it out. */
export const optionalEmail = z
  .email()
  .max(200)
  .or(z.literal(''))
  .nullish()
  .transform((value) => value || null);

export const party = z.strictObject({
  name: text(140, 2),
  country,
  address: optionalText(200),
  taxId: optionalText(40),
  email: optionalEmail,
});

/** Files travel inside JSON, so the browser and other programs use the same endpoint. */
export const files = z
  .array(
    z.strictObject({
      name: text(120),
      type: text(100),
      content: z.base64().max(Math.ceil(MAX_FILE_BYTES / 3) * 4),
    }),
  )
  .max(MAX_FILES)
  .optional();

const base64Url = (max: number) =>
  z
    .string()
    .regex(/^[A-Za-z0-9_-]+$/)
    .max(max);
export const approvalProof = z.discriminatedUnion('method', [
  z.strictObject({ method: z.literal('hosted') }),
  z.strictObject({
    method: z.literal('passkey'),
    credentialId: base64Url(1_400),
    authenticatorData: base64Url(2_000),
    clientDataJSON: base64Url(4_000),
    signature: base64Url(200),
  }),
  z.strictObject({ method: z.literal('wallet'), signature: z.string().regex(/^0x[0-9a-fA-F]{130}$/) }),
]);
export const keyInput = z.discriminatedUnion('method', [
  z.strictObject({ method: z.literal('hosted') }),
  z.strictObject({
    method: z.literal('passkey'),
    token: z.string().max(2_000),
    credentialId: base64Url(1_400),
    clientDataJSON: base64Url(4_000),
    publicKey: base64Url(400),
    label: text(60),
  }),
  z.strictObject({
    method: z.literal('wallet'),
    address: typedAddress,
    signature: z.string().regex(/^0x[0-9a-fA-F]{130}$/),
    label: text(60),
  }),
]);

/** Drops what was not sent, so that "not given" and "given as empty" stay two things. */
export const defined = <T extends object>(value: T) =>
  Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)) as {
    [K in keyof T]: Exclude<T[K], undefined>;
  };

/** Adds the bearer-token requirement to a route's OpenAPI description. */
export const secured = { security: [{ bearerAuth: [] }] };

/** Several statements can be told apart by their file name; what is in it is up to the caller. */
export const download = (file: { name: string }) =>
  `attachment; filename="${file.name.replace(/[^\w.-]+/g, '_')}"; filename*=UTF-8''${encodeURIComponent(file.name)}`;
