import type { MyPay } from '@payvoy/api/contract';
import { checkPayLine, type Hex } from '@payvoy/core';
import { FileCheck2 } from 'lucide-react';
import { Link } from 'react-router';
import { Money, Postmark, Slip, SlipField, Stamped } from '../../components/money';
import { PayslipView } from '../../components/payslip';
import { Badge, Button, Empty, Load, PageHeader, Panel } from '../../components/ui';
import { saveJson } from '../../lib/api';
import { useUser } from '../../lib/auth';
import { useApi } from '../../lib/data';
import { formatDate, formatMonth } from '../../lib/format';
import { payslipFile } from '../../lib/proofs';

/** What somebody was paid, with payslips they can prove to a bank or landlord. */
export default function MyPayPage() {
  const pay = useApi<MyPay>('/v1/my-pay');
  const { organization } = useUser();
  return (
    <>
      <PageHeader
        title="My pay"
        description={
          <>
            Each payslip can be saved as a file. Whoever gets it can check on{' '}
            <Link to="/verify" className="prose-link">
              the verify page
            </Link>{' '}
            that your employer’s contract paid exactly this, without seeing what your colleagues earn.
          </>
        }
      />
      <Load query={pay}>
        {(entries) =>
          entries.length ? (
            <ul className="space-y-6">
              {entries.map((entry) => (
                <li key={entry.id}>
                  <Payslip entry={entry} name={organization.name} />
                </li>
              ))}
            </ul>
          ) : (
            <Panel>
              <Empty title="Nothing yet">
                Your payslips appear here after the first pay run that includes you.
              </Empty>
            </Panel>
          )
        }
      </Load>
    </>
  );
}

function Payslip({ entry, name }: { entry: MyPay[number]; name: string }) {
  const { line, proof, linesRoot } = entry.proof;
  // Worked out in this browser, from the amount shown.
  const proven = !!proof && checkPayLine(line, proof as Hex[], linesRoot);
  return (
    <Slip
      stub={
        <div className="flex h-full flex-col gap-3">
          <p className="font-bold">Payslip</p>
          <SlipField label="From">{entry.employer}</SlipField>
          <SlipField label="For">{entry.period ? formatMonth(entry.period) : entry.title}</SlipField>
          <SlipField label="Paid">{formatDate(entry.paidAt)}</SlipField>
          {entry.paidAt && (
            <Postmark
              at={entry.paidAt}
              block={entry.blockNumber}
              word="PAID"
              className="mt-auto w-44 max-w-full text-stamp"
            />
          )}
        </div>
      }
    >
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="text-[0.6875rem] leading-4 font-bold">Arrived</p>
          <Money micro={entry.amount} currency={entry.currency} className="head text-2xl" />
        </div>
        {proven && <Badge tone="ok">On the approved list</Badge>}
      </div>
      <div className="mt-4 max-w-md">
        {entry.payslip && <PayslipView payslip={entry.payslip} currency={entry.currency} />}
      </div>
      <div className="mt-5 flex flex-wrap items-center gap-x-5 gap-y-3 border-t border-line pt-4">
        {proof && (
          <Button
            size="sm"
            variant="secondary"
            onClick={() =>
              saveJson(payslipFile(entry, name), `payslip-${entry.period ?? entry.reference}.json`)
            }
          >
            <FileCheck2 className="size-4" aria-hidden /> Save with proof
          </Button>
        )}
        {entry.receiptId && <Stamped receiptId={entry.receiptId}>Receipt on the chain</Stamped>}
      </div>
    </Slip>
  );
}
