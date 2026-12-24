import type { Hex } from '@payvoy/core';
import { useState } from 'react';
import { CURRENCIES, type Currency } from '@payvoy/core';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useMeta } from '../lib/data';
import { FormDialog, MoneyField } from './forms';
import { Address, QrCode } from './money';
import { Button, CopyButton, Dialog, Notice } from './ui';

/** How money gets into the account: one address for every coin, and play money on the demo network. */
export function Receive({ account, home }: { account: Hex; home: Currency }) {
  const [open, setOpen] = useState<'address' | 'demo' | null>(null);
  const [amount, setAmount] = useState<number | null>(25_000_000_000);
  const [currency, setCurrency] = useState<Currency>(home);
  const { isAdmin } = useAuth();
  const meta = useMeta().data;
  const close = () => setOpen(null);
  return (
    <>
      <Button size="sm" variant="secondary" onClick={() => setOpen('address')}>
        Add money
      </Button>
      <Dialog open={open === 'address'} onClose={close} title="Add money">
        <p className="text-sm text-muted">
          Send any of these coins on {meta?.network.name} to the address of your account, from an exchange or
          another wallet:{' '}
          {meta?.coins.map((coin) => `${coin.symbol} (${CURRENCIES[coin.currency].name})`).join(', ')}.
        </p>
        <div className="mt-5 flex flex-wrap items-center gap-5">
          <QrCode value={account} label="The address of your account" className="size-32 rounded" />
          <div className="min-w-0 flex-1 basis-56 space-y-3">
            <Address value={account} full />
            <CopyButton value={account} label="Copy the address" />
          </div>
        </div>
        <Notice className="mt-5">
          Customers do not need this address. Each invoice has one of its own, so their payments find their
          invoice by themselves.
        </Notice>
        {meta?.network.demo && isAdmin && (
          <Button variant="secondary" className="mt-5" onClick={() => setOpen('demo')}>
            Take some demo money
          </Button>
        )}
      </Dialog>
      <FormDialog
        open={open === 'demo'}
        onClose={close}
        title="Take some demo money"
        submit="Add it"
        done="Demo money is in your account."
        action={() =>
          api('/v1/balances/demo-money', { body: { currency, amount: Math.floor((amount ?? 0) / 1e6) } })
        }
      >
        <MoneyField
          label="Amount"
          amount={amount}
          onAmount={setAmount}
          currency={currency}
          onCurrency={setCurrency}
          hint="Whole units. These coins have no value."
        />
      </FormDialog>
    </>
  );
}
