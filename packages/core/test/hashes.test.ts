import { p256 } from '@noble/curves/nist.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { encodeAbiParameters, hashTypedData, keccak256, parseAbiParameters } from 'viem';
import { describe, expect, it } from 'vitest';
import {
  accountDomain,
  checkPayLine,
  dealIdOf,
  describeOrder,
  encodePasskeySignature,
  fromBase64Url,
  invoiceIdOf,
  newSalt,
  ORDER_KIND_CODES,
  ORDER_KINDS,
  ORDER_TYPES,
  orderHash,
  passkeyChallenge,
  passkeyKey,
  payLineLeaf,
  payLineProof,
  payLineTree,
  readDerSignature,
  readPublicKey,
  receiptIdOf,
  signerIdOf,
  toHex,
  UNLIMITED,
  verifyPasskey,
  walletKey,
  ZERO_HASH,
  type Hex,
  type OrderKind,
  type OrderMessages,
} from '../src/index.js';

const A: Hex = '0x00000000000000000000000000000000000000a1';
const B: Hex = '0x00000000000000000000000000000000000000b2';
const C: Hex = '0x5fbdb2315678afecb367f032d93f642f64180aa3';
const H: Hex = `0x${'ab'.repeat(32)}`;
const times = { notBefore: 1_790_000_000, validUntil: 1_800_000_000 };
const { validUntil } = times;
const salt = newSalt();

const SAMPLES: OrderMessages = {
  payment: {
    payee: A,
    token: C,
    amount: 1_250_000_000,
    fundingToken: B,
    maxSpend: 1_460_000_000,
    invoiceId: H,
    memo: H,
    ...times,
    salt,
  },
  pay_run: {
    linesRoot: H,
    lineCount: 14,
    budgets: [
      { token: A, maxSpend: 5_000_000 },
      { token: B, maxSpend: 7 },
    ],
    purchases: [{ token: C, maxAmount: 4_250_000 }],
    newPayees: true,
    memo: ZERO_HASH,
    ...times,
    salt,
  },
  conversion: { sellToken: A, buyToken: B, sellAmount: 10, minBuyAmount: 9, ...times, salt },
  withdrawal: { to: A, token: B, amount: 77, validUntil, salt },
  fund_escrow: { dealId: H, firstMilestone: 1, milestoneCount: 2, token: A, maxSpend: 90, ...times, salt },
  escrow_decision: {
    dealId: H,
    milestone: 2,
    decision: 9,
    sellerBps: 6500,
    dueAt: 0,
    documentHash: H,
    validUntil,
    salt,
  },
  invoice: {
    payer: A,
    token: B,
    amount: 5,
    dueAt: 6,
    discountUntil: 3,
    discountBps: 200,
    documentHash: H,
    validUntil,
    salt,
  },
  invoice_cancellation: { invoiceId: H, validUntil, salt },
  set_signer: { kind: 1, x: H, y: H, roles: 3, validUntil, salt },
  set_policy: {
    adminApprovals: 2,
    newPayeeApprovals: 1,
    payeeDelay: 86_400,
    tiers: [
      { upTo: 1_000_000_000, approvals: 1 },
      { upTo: UNLIMITED, approvals: 2 },
    ],
    validUntil,
    salt,
  },
  set_payees: { payees: [A, B, C], known: true, validUntil, salt },
  set_mandate: {
    agent: A,
    token: B,
    perPayment: 50,
    perPeriod: 200,
    period: 86_400,
    expiresAt: validUntil,
    validUntil,
    salt,
  },
  set_auto_convert: { token: A, into: B, keep: 100, maxSpreadBps: 80, validUntil, salt },
  set_guardian: { guardian: A, delay: 604_800, validUntil, salt },
  set_frozen: { frozen: true, validUntil, salt },
  stop_order: { orderHash: H, validUntil, salt },
  cancel_recovery: { signerId: H, validUntil, salt },
};

/** viem wants big integers for every number wider than 48 bits. */
const forViem = (types: typeof ORDER_TYPES, name: string, message: Record<string, unknown>): object =>
  Object.fromEntries(
    types[name]!.map(({ name: key, type }) => {
      const base = type.replace('[]', '');
      const convert = (value: unknown): unknown =>
        types[base]
          ? forViem(types, base, value as never)
          : /^uint/.test(base)
            ? BigInt(value as number)
            : value;
      const value = message[key];
      return [key, type.endsWith('[]') ? (value as unknown[]).map(convert) : convert(value)];
    }),
  );

describe('order hashes', () => {
  it.each(ORDER_KIND_CODES)('match viem for %s', (kind: OrderKind) => {
    const { type } = ORDER_KINDS[kind];
    const expected = hashTypedData({
      domain: accountDomain(31337, C),
      types: ORDER_TYPES,
      primaryType: type,
      message: forViem(ORDER_TYPES, type, SAMPLES[kind] as never),
    } as never);
    expect(orderHash(31337, C, kind, SAMPLES[kind])).toBe(expected);
  });

  it('change with every single field', () => {
    const base = orderHash(31337, C, 'payment', SAMPLES.payment);
    const others = [
      orderHash(1, C, 'payment', SAMPLES.payment),
      orderHash(31337, A, 'payment', SAMPLES.payment),
      ...Object.entries({ payee: B, token: A, amount: 1, fundingToken: C, maxSpend: 1, salt: '1' }).map(
        ([key, value]) => orderHash(31337, C, 'payment', { ...SAMPLES.payment, [key]: value }),
      ),
    ];
    expect(new Set([base, ...others]).size).toBe(others.length + 1);
  });

  it('refuse messages with a field missing', () => {
    const { payee: _payee, ...rest } = SAMPLES.payment;
    expect(() => orderHash(1, C, 'payment', rest as never)).toThrow('payee');
  });
});

describe('orders in plain words', () => {
  const lookup = { coin: () => 'EUR', name: (address: Hex) => (address === A ? 'Acme' : null) };
  it.each(ORDER_KIND_CODES)('describe %s', (kind: OrderKind) => {
    const words = describeOrder(kind, SAMPLES[kind], lookup);
    expect(words.title.length).toBeGreaterThan(5);
    expect(words.lines.some((line) => line.label === 'Valid until')).toBe(true);
    expect(JSON.stringify(words)).not.toMatch(/undefined|NaN|\[object/);
  });
  it('say who gets how much', () => {
    const words = describeOrder('payment', SAMPLES.payment, lookup);
    expect(words.title).toBe('Pay 1,250.00 EUR to Acme');
    expect(words.lines).toContainEqual({ label: 'At most from your account', value: '1,460.00 EUR' });
  });
});

describe('ids', () => {
  const terms = {
    payee: A,
    payer: B,
    token: C,
    amount: 48_000_000_000,
    dueAt: 1_790_000_000,
    discountUntil: 1_780_000_000,
    discountBps: 200,
    documentHash: H,
  };
  it('match abi.encode for invoices and receipts', () => {
    const invoice = '(address,address,address,uint256,uint64,uint64,uint16,bytes32)';
    expect(invoiceIdOf(31337, C, A, terms)).toBe(
      keccak256(
        encodeAbiParameters(parseAbiParameters(`uint256,address,address,${invoice}`), [
          31337n,
          C,
          A,
          [A, B, C, 48_000_000_000n, 1_790_000_000n, 1_780_000_000n, 200, H],
        ] as never),
      ),
    );
    const receipt = '(address,address,address,uint256,uint256,bytes32,bytes32,uint64,uint64)';
    expect(
      receiptIdOf(31337, C, {
        payer: A,
        payee: B,
        token: C,
        amount: 5,
        fee: 1,
        invoiceId: H,
        memo: ZERO_HASH,
        paidAt: 9,
        number: 12,
      }),
    ).toBe(
      keccak256(
        encodeAbiParameters(parseAbiParameters(`uint256,address,${receipt}`), [
          31337n,
          C,
          [A, B, C, 5n, 1n, H, ZERO_HASH, 9n, 12n],
        ] as never),
      ),
    );
  });

  it('match abi.encode for deals, which hold a list', () => {
    const deal = {
      buyer: A,
      seller: B,
      arbiter: C,
      inspector: A,
      token: C,
      arbiterFeeBps: 200,
      fallbackSellerBps: 5000,
      reviewPeriod: 604_800,
      arbiterPeriod: 1_209_600,
      acceptBy: 1_790_000_000,
      documentHash: H,
      salt: '12345678901234567890',
      milestones: [
        { amount: 1, dueAt: 2 },
        { amount: 3, dueAt: 4 },
        { amount: 5, dueAt: 6 },
      ],
    };
    const type =
      '(address,address,address,address,address,uint16,uint16,uint32,uint32,uint64,bytes32,uint256,(uint128,uint64)[])';
    expect(dealIdOf(31337, C, deal)).toBe(
      keccak256(
        encodeAbiParameters(parseAbiParameters(`uint256,address,${type}`), [
          31337n,
          C,
          [
            A,
            B,
            C,
            A,
            C,
            200,
            5000,
            604_800,
            1_209_600,
            1_790_000_000n,
            H,
            12345678901234567890n,
            [
              [1n, 2n],
              [3n, 4n],
              [5n, 6n],
            ],
          ],
        ] as never),
      ),
    );
  });

  it('match abi.encode for signers', () => {
    const encode = (kind: number, x: Hex, y: Hex) =>
      keccak256(encodeAbiParameters(parseAbiParameters('uint8,bytes32,bytes32'), [kind, x, y]));
    expect(signerIdOf(walletKey(C))).toBe(encode(0, `0x${'0'.repeat(24)}${C.slice(2)}`, ZERO_HASH));
    expect(signerIdOf(passkeyKey(H, H))).toBe(encode(1, H, H));
  });
});

describe('pay run lists', () => {
  const lines = Array.from({ length: 7 }, (_, index) => ({
    index,
    payee: A,
    token: C,
    amount: 1000 + index,
    invoiceId: ZERO_HASH,
    memo: H,
  }));
  it('hash lines as the contract does', () => {
    const inner = keccak256(
      encodeAbiParameters(parseAbiParameters('(uint32,address,address,uint256,bytes32,bytes32)'), [
        [3, A, C, 1003n, ZERO_HASH, H],
      ]),
    );
    expect(payLineLeaf(lines[3]!)).toBe(keccak256(inner));
  });
  it('prove every line and nothing else', () => {
    const tree = payLineTree(lines);
    for (const line of lines) {
      const proof = payLineProof(tree, line.index);
      expect(checkPayLine(line, proof, tree.root)).toBe(true);
      expect(checkPayLine({ ...line, amount: line.amount + 1 }, proof, tree.root)).toBe(false);
    }
  });
});

describe('passkeys', () => {
  const secret = p256.utils.randomSecretKey();
  const point = p256.getPublicKey(secret, false);
  const x = toHex(point.subarray(1, 33));
  const y = toHex(point.subarray(33));
  const digest = orderHash(31337, C, 'payment', SAMPLES.payment);
  const clientDataJSON = JSON.stringify({
    type: 'webauthn.get',
    challenge: passkeyChallenge(digest),
    origin: 'http://localhost:8880',
    crossOrigin: false,
  });
  const authenticatorData = new Uint8Array(37);
  authenticatorData.set(sha256(new TextEncoder().encode('localhost')));
  authenticatorData[32] = 5;
  const sign = (json = clientDataJSON, auth = authenticatorData) =>
    p256.sign(new Uint8Array([...auth, ...sha256(new TextEncoder().encode(json))]), secret, {
      format: 'der',
      lowS: false,
    });
  const expected = { x, y, digest, rpId: 'localhost' };

  it('accept a genuine approval', () => {
    for (let i = 0; i < 20; i++) {
      const signature = sign();
      expect(verifyPasskey({ authenticatorData, clientDataJSON, signature }, expected)).toBe(true);
      const { s } = readDerSignature(signature);
      expect(BigInt(s) <= p256.Point.Fn.ORDER / 2n).toBe(true);
    }
  });
  it('refuse another order, another site, a locked device and a changed signature', () => {
    const signature = sign();
    const check = (change: object, assertion = {}) =>
      verifyPasskey(
        { authenticatorData, clientDataJSON, signature, ...assertion },
        { ...expected, ...change },
      );
    expect(check({ digest: H })).toBe(false);
    expect(check({ rpId: 'evil.example' })).toBe(false);
    const locked = Uint8Array.from(authenticatorData);
    locked[32] = 1;
    expect(check({}, { authenticatorData: locked, signature: sign(clientDataJSON, locked) })).toBe(false);
    const broken = Uint8Array.from(signature);
    broken[12]! ^= 1;
    expect(check({}, { signature: broken })).toBe(false);
  });
  it('encode as the contract decodes', () => {
    const signature = sign();
    const { r, s } = readDerSignature(signature);
    expect(encodePasskeySignature({ authenticatorData, clientDataJSON, signature })).toBe(
      encodeAbiParameters(parseAbiParameters('bytes32,bytes32,uint256,uint256,bytes,string'), [
        r,
        s,
        23n,
        1n,
        toHex(authenticatorData),
        clientDataJSON,
      ]),
    );
  });
  it('read the public key a browser hands out', () => {
    const spki = fromBase64Url('MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE');
    expect(readPublicKey(new Uint8Array([...spki, ...point.subarray(1)]))).toEqual({ x, y });
    expect(() => readPublicKey(new Uint8Array(91))).toThrow('P-256');
  });
});
