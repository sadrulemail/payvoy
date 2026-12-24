import type { Database } from '../db/client.js';

/** Demo sign-ins only. The password is public, so these accounts exist on demo networks alone. */
export const DEMO_PASSWORD = 'Demo-Password-2026';

export interface DemoAccount {
  email: string;
  person: string;
  organisation: string;
  role: string;
  /** What this person sees, for the sign-in page. */
  about: string;
}

export const DEMO_ACCOUNTS: DemoAccount[] = [
  {
    email: 'maeve@aldermoor.example',
    person: 'Maeve Corrigan',
    organisation: 'Aldermoor Instruments Ltd',
    role: 'Finance director, administrator',
    about:
      'Approves payments, sets the rules, sees everything of a company in Ireland that pays suppliers abroad.',
  },
  {
    email: 'tobias@aldermoor.example',
    person: 'Tobias Renn',
    organisation: 'Aldermoor Instruments Ltd',
    role: 'Accounts payable, prepares payments',
    about: 'Enters bills and pay runs. Cannot approve them.',
  },
  {
    email: 'ines@aldermoor.example',
    person: 'Inés Duarte',
    organisation: 'Aldermoor Instruments Ltd',
    role: 'Head of operations, approver',
    about: 'The second approval on larger payments.',
  },
  {
    email: 'wei@kestrelbay.example',
    person: 'Tan Wei Ling',
    organisation: 'Kestrel Bay Precision Pte Ltd',
    role: 'Owner of a supplier in Singapore',
    about: 'Issues invoices, delivers a machine under escrow, gets paid in Singapore dollars.',
  },
  {
    email: 'ana@lagoa.example',
    person: 'Ana Beatriz Moura',
    organisation: 'Ana Beatriz Moura',
    role: 'Contractor in Brazil',
    about: 'Sees nobody else’s pay, invoices the company, and holds the money alone.',
  },
  {
    email: 'judith@quayside.example',
    person: 'Judith Amankwah',
    organisation: 'Quayside Arbitration Chambers',
    role: 'Arbiter',
    about: 'Decides escrow disputes: reads both sides, signs a split.',
  },
  {
    email: 'desk@meridian.example',
    person: 'Oskar Lind',
    organisation: 'Meridian Liquidity',
    role: 'Liquidity provider',
    about: 'Quotes exchange rates and settles conversions.',
  },
  {
    email: 'ops@payvoy.example',
    person: 'Farida Noor',
    organisation: 'Payvoy',
    role: 'Platform operator',
    about: 'Reviews sign-ups and sanctions matches, watches the system.',
  },
];

/** The sign-ins of the demo network, as far as they were loaded. */
export async function demoAccounts(db: Database) {
  const { rows } = await db.query<{ email: string }>(
    'SELECT email FROM users WHERE email = ANY($1::text[]) AND active',
    [DEMO_ACCOUNTS.map((account) => account.email)],
  );
  const present = new Set(rows.map((row) => row.email));
  return { password: DEMO_PASSWORD, accounts: DEMO_ACCOUNTS.filter((account) => present.has(account.email)) };
}
