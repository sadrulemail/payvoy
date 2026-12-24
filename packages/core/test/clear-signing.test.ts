import { describe, expect, it } from 'vitest';
import {
  accountDescriptor,
  bytes32ToText,
  discountedAmount,
  encodeType,
  memoText,
  ORDER_KIND_CODES,
  ORDER_KINDS,
  ORDER_TYPES,
  portion,
  roundCents,
  SIGNER_ROLES,
  textToBytes32,
  type Hex,
} from '../src/index.js';

const account = `0x${'ab'.repeat(20)}` as Hex;
const file = accountDescriptor(31337, account, 'https://payvoy.example');
type Types = Record<string, readonly { name: string; type: string }[]>;

/** Every value inside an order, written the way ERC-7730 points at it: `budgets.[].token`. */
function paths(type: string, prefix = ''): string[] {
  return (ORDER_TYPES as Types)[type]!.flatMap(({ name, type: field }) => {
    const [, base, list] = /^(\w+)(\[\])?$/.exec(field)!;
    const path = `${prefix}${name}${list ? '.[]' : ''}`;
    return base! in ORDER_TYPES ? paths(base!, `${path}.`) : [path];
  });
}

describe('the display file for wallets', () => {
  const formats = file.display.formats;

  it('covers every kind of order, for this account on this network only', () => {
    expect(Object.keys(formats)).toHaveLength(ORDER_KIND_CODES.length);
    expect(file.context.eip712).toEqual({
      domain: { name: 'Payvoy Account', version: '1' },
      deployments: [{ chainId: 31337, address: account }],
    });
  });

  it.each(ORDER_KIND_CODES)('shows everything that is signed in "%s", with a label', (kind) => {
    const type = ORDER_KINDS[kind].type;
    const format = formats[encodeType(ORDER_TYPES, type)]!;
    const signed = paths(type);
    const shown = new Set<string>();
    for (const field of format.fields) {
      expect(signed, field.path).toContain(field.path);
      if (field.visible === 'never') {
        // Only the random number may stay hidden.
        expect(field.path).toBe('salt');
      } else {
        expect(field.label, field.path).toMatch(/^[A-Z]/);
      }
      shown.add(field.path);
      const token = field.params?.tokenPath;
      if (typeof token === 'string') {
        expect(signed, token).toContain(token);
        // The coin is part of how the amount is shown.
        shown.add(token);
      }
      const list = /^\$\.metadata\.enums\.(\w+)$/.exec(String(field.params?.$ref ?? ''))?.[1];
      if (list) expect(file.metadata.enums).toHaveProperty(list);
    }
    expect(signed.filter((path) => !shown.has(path))).toEqual([]);
  });

  it('has a word for every combination of rights Payvoy hands out', () => {
    const roles = file.metadata.enums.roles as Record<number, string>;
    const { admin, approver, office } = SIGNER_ROLES;
    for (const rights of [0, admin, approver, admin | approver, office])
      expect(roles[rights], String(rights)).toMatch(/^[A-Z]/);
  });
});

describe('references in receipts', () => {
  it('are shown as text only when they are text', () => {
    expect(memoText(textToBytes32('PV-7KQ2M9XD'))).toBe('PV-7KQ2M9XD');
    expect(memoText(`0x${'00'.repeat(32)}`)).toBeNull();
    // An invoice id: random bytes, here some that look like letters.
    expect(memoText(`0x41424344${'9f'.repeat(28)}`)).toBeNull();
    expect(memoText(`0x4142${'00'.repeat(20)}${'43'.repeat(10)}`)).toBeNull();
    expect(bytes32ToText(textToBytes32('x'.repeat(31)))).toBe('x'.repeat(31));
  });
});

describe('percentages and cents', () => {
  it('are exact for the largest amounts, where plain multiplication loses digits', () => {
    const large = 999_999_999_999_999;
    expect(portion(large, 9_999)).toBe(Number((BigInt(large) * 9_999n) / 10_000n));
    expect(large - portion(large, 3_333)).toBe(discountedAmount(large, 3_333));
    expect(portion(1, 9_999)).toBe(0);
  });

  it('round half a cent up, also when the computer stores it a little below', () => {
    expect(1.005 * 1_000_000).toBeLessThan(1_005_000);
    expect(roundCents(1.005 * 1_000_000)).toBe(1_010_000);
    expect(roundCents(-1.005 * 1_000_000)).toBe(-1_010_000);
    expect(roundCents(1_004_999)).toBe(1_000_000);
  });
});
