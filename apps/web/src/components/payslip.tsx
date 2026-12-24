import type { Currency, Payslip } from '@payvoy/core';
import type { ReactNode } from 'react';
import { Money } from './money';
import { cn } from './ui';

/** From base pay to what arrives. */
export function PayslipView({ payslip, currency }: { payslip: Payslip; currency: Currency }) {
  const line = (label: ReactNode, micro: number, look?: 'sum' | 'less') => (
    <div
      key={String(label)}
      className={cn(
        'flex items-baseline justify-between gap-6 py-1.5',
        look === 'sum' && 'border-t border-ink font-semibold',
      )}
    >
      <dt className={look === 'sum' ? undefined : 'text-muted'}>{label}</dt>
      <dd>
        <Money micro={look === 'less' ? -micro : micro} currency={currency} />
      </dd>
    </div>
  );
  return (
    <dl className="text-sm">
      {line('Base pay', payslip.base)}
      {payslip.extras.map((extra) => line(extra.label, extra.amount))}
      {(payslip.extras.length > 0 || payslip.deductions.length > 0) && line('Gross', payslip.gross, 'sum')}
      {payslip.deductions.map((entry) => line(entry.label, entry.amount, 'less'))}
      {line('Paid out', payslip.net, 'sum')}
    </dl>
  );
}
