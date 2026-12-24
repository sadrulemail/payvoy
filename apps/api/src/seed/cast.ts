import { toMicro, type Hex } from '@payvoy/core';
import { DEMO_ACCOUNTS } from './accounts.js';
import type { CastMember, CastOrg } from './world.js';

/** Someone visitors can sign in as; the name and address are the ones on the sign-in page. */
const visitor = (key: string, email: string, role: CastMember['role'], title: string): CastMember => {
  const account = DEMO_ACCOUNTS.find((entry) => entry.email === email)!;
  return { key, name: account.person, email, role, title };
};
const colleague = (
  key: string,
  name: string,
  email: string,
  role: CastMember['role'],
  title: string,
): CastMember => ({
  key,
  name,
  email,
  role,
  title,
});

/** Every company, person and number here is invented. */
export const PLATFORM: CastOrg[] = [
  {
    key: 'payvoy',
    kind: 'operator',
    name: 'Payvoy',
    country: 'IE',
    city: 'Dublin',
    people: [visitor('farida', 'ops@payvoy.example', 'admin', 'Operations')],
  },
  {
    key: 'meridian',
    kind: 'maker',
    name: 'Meridian Liquidity',
    country: 'GB',
    city: 'London',
    people: [visitor('oskar', 'desk@meridian.example', 'admin', 'Head of the desk')],
    money: {
      USD: 3_400_000,
      EUR: 2_900_000,
      GBP: 1_800_000,
      SGD: 3_100_000,
      MXN: 42_000_000,
      BRL: 11_500_000,
    },
  },
  {
    key: 'bluestrait',
    kind: 'maker',
    name: 'Blue Strait Markets',
    country: 'SG',
    city: 'Singapore',
    people: [colleague('hana', 'Hana Sato', 'desk@bluestrait.example', 'admin', 'Trader')],
    money: {
      USD: 2_100_000,
      EUR: 1_600_000,
      GBP: 900_000,
      SGD: 4_200_000,
      MXN: 18_000_000,
      BRL: 6_000_000,
    },
  },
  {
    key: 'quayside',
    kind: 'arbiter',
    name: 'Quayside Arbitration Chambers',
    country: 'CH',
    city: 'Basel',
    people: [visitor('judith', 'judith@quayside.example', 'admin', 'Arbiter')],
  },
  {
    key: 'halden',
    kind: 'arbiter',
    name: 'Halden Board of Engineers',
    country: 'NO',
    city: 'Halden',
    people: [colleague('mikkel', 'Mikkel Bech', 'office@haldenboard.example', 'admin', 'Secretary')],
  },
];

export const ALDERMOOR: CastOrg = {
  key: 'aldermoor',
  kind: 'company',
  name: 'Aldermoor Instruments Ltd',
  country: 'IE',
  currency: 'EUR',
  city: 'Galway',
  addressLine: 'Unit 4, Harbour Row',
  website: 'https://aldermoor.example',
  email: 'accounts@aldermoor.example',
  registrationNo: 'DEMO-IE-4471',
  taxId: 'IE-DEMO-4471',
  people: [
    visitor('maeve', 'maeve@aldermoor.example', 'admin', 'Finance director'),
    visitor('ines', 'ines@aldermoor.example', 'approver', 'Head of operations'),
    visitor('tobias', 'tobias@aldermoor.example', 'member', 'Accounts payable'),
    colleague('colm', 'Colm Breathnach', 'colm@tallyhouse.example', 'viewer', 'External accountant'),
  ],
  policy: {
    adminApprovals: 1,
    newPayeeApprovals: 1,
    payeeDelay: 86_400,
    tiers: [
      { upTo: toMicro(5_000), approvals: 1 },
      { upTo: null, approvals: 2 },
    ],
  },
  money: { EUR: 420_000, USD: 60_000 },
};

export const KESTREL: CastOrg = {
  key: 'kestrel',
  kind: 'company',
  name: 'Kestrel Bay Precision Pte Ltd',
  country: 'SG',
  currency: 'SGD',
  city: 'Singapore',
  addressLine: '12 Mandai Works Lane',
  website: 'https://kestrelbay.example',
  email: 'sales@kestrelbay.example',
  registrationNo: 'DEMO-SG-2093',
  taxId: 'SG-DEMO-2093',
  people: [visitor('wei', 'wei@kestrelbay.example', 'admin', 'Managing director')],
  money: { SGD: 40_000 },
};

export const MIRASOL: CastOrg = {
  key: 'mirasol',
  kind: 'company',
  name: 'Talleres Mirasol S.A. de C.V.',
  country: 'MX',
  currency: 'MXN',
  city: 'Querétaro',
  addressLine: 'Calle Nogal 118',
  email: 'ventas@mirasol.example',
  registrationNo: 'DEMO-MX-7730',
  taxId: 'MX-DEMO-7730',
  people: [colleague('rodrigo', 'Rodrigo Salcedo', 'rodrigo@mirasol.example', 'admin', 'Owner')],
  money: { MXN: 600_000 },
};

export const LAGOA: CastOrg = {
  key: 'lagoa',
  kind: 'company',
  name: 'Estúdio Lagoa Azul Ltda',
  country: 'BR',
  currency: 'BRL',
  city: 'Florianópolis',
  addressLine: 'Rua das Garças 42',
  email: 'ola@lagoaazul.example',
  registrationNo: 'DEMO-BR-0158',
  taxId: 'BR-DEMO-0158',
  people: [colleague('caio', 'Caio Fontes', 'caio@lagoaazul.example', 'admin', 'Partner')],
  money: { BRL: 80_000 },
};

export const THORNBURY: CastOrg = {
  key: 'thornbury',
  kind: 'company',
  name: 'Thornbury Calibration Ltd',
  country: 'GB',
  currency: 'GBP',
  city: 'Sheffield',
  addressLine: '9 Foundry Yard',
  email: 'office@thornbury.example',
  registrationNo: 'DEMO-GB-6612',
  taxId: 'GB-DEMO-6612',
  people: [colleague('harriet', 'Harriet Vale', 'harriet@thornbury.example', 'admin', 'Director')],
  money: { GBP: 90_000 },
};

export const ANA: CastOrg = {
  key: 'ana',
  kind: 'person',
  name: 'Ana Beatriz Moura',
  country: 'BR',
  currency: 'BRL',
  people: [visitor('ana', 'ana@lagoa.example', 'admin', 'Embedded software')],
  money: { BRL: 1_200 },
};

export const PRIYA: CastOrg = {
  key: 'priya',
  kind: 'person',
  name: 'Priya Raman',
  country: 'IN',
  currency: 'USD',
  people: [colleague('priya', 'Priya Raman', 'priya@raman.example', 'admin', 'Test automation')],
};

/** Payees with a wallet of their own and no Payvoy account. The addresses are made up; nobody holds their keys. */
export const WALLETS = {
  nordwind: '0x5b1e07c4d2a9836f1c4be7705d3a92f86e10b7d3',
  crates: '0x91d4a3b8f05e6c27d18f4490ab3e75c2d6081fa4',
  jurong: '0x3ac9e2f7710b5d48e6a1905cf2d83b7046e5c918',
  okonkwo: '0xc7204fd1938ae5b60d7f21c85be0496a3f19d25e',
  papelaria: '0x68f0b19d5ce2473ab8e610f94d27c53a01be78f6',
  landlord: '0x2e85d70f61c3b94a0df7e8261b5ac9430fd17ec2',
  daniel: '0xa4f3160e8b2dc759037ae4c11f96b58d2e70cb31',
  tomasz: '0x7d0c5be291f8a36e4b13d07265cea9f8140b6e97',
  lucia: '0xe61b8a4d037cf592be25d8106a94f37cd0583b1f',
  stolen: '0x0f77c9a1e25d4b38960ea2f5b1c743d80a6be459',
  guardian: '0xb29e4c60d7f1358a942eb0c73d68f51a07ce3964',
} satisfies Record<string, Hex>;
