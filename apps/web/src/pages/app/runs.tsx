import type { Runs, StartedPayroll } from '@payvoy/api/contract';
import { RUN_STATUSES } from '@payvoy/core';
import { CalendarClock, ListPlus } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { FormDialog } from '../../components/forms';
import { FundingFields, useFunding } from '../../components/funding';
import { MoneyList } from '../../components/money';
import {
  Button,
  cn,
  Empty,
  Field,
  Folded,
  FOLDS,
  Input,
  LinkButton,
  Load,
  Notice,
  PageHeader,
  Panel,
  Status,
  Table,
} from '../../components/ui';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useApi } from '../../lib/data';
import { formatDate, formatMonth, listed, today } from '../../lib/format';

export default function RunsPage() {
  const runs = useApi<Runs>('/v1/runs', { refetchMs: 15_000 });
  const { canWrite, is } = useAuth();
  const [starting, setStarting] = useState(false);
  return (
    <>
      <PageHeader
        title="Pay runs"
        description="Many payments, one approval. Everybody gets their own currency, and nobody is ever paid twice in a run."
        actions={
          canWrite && (
            <>
              <LinkButton to="/app/runs/batch" variant="secondary">
                <ListPlus className="size-4" aria-hidden /> Pay a list
              </LinkButton>
              {is('company') && (
                <Button onClick={() => setStarting(true)}>
                  <CalendarClock className="size-4" aria-hidden /> Start payroll
                </Button>
              )}
            </>
          )
        }
      />
      <Load query={runs}>
        {(rows) => (
          <>
            <Panel flush>
              {rows.length ? (
                <Table caption="Pay runs" head={['Run', '~Pay day', '~Paid', 'Amounts', '~Status']}>
                  {rows.map((run) => (
                    <tr key={run.id} className="relative hover:bg-sunken/50">
                      <td className="sm:min-w-48">
                        <Link to={`/app/runs/${run.id}`} className="font-medium after:absolute after:inset-0">
                          {run.title}
                        </Link>
                        <span className="block text-muted max-sm:hidden">
                          <span className="serial">{run.reference}</span>
                          {run.createdBy && `, ${run.createdBy}`}
                        </span>
                        <Folded>
                          <span className="mb-1.5 block">
                            {payDay(run)}, {run.paid} of {run.count} paid
                          </span>
                          <Status of={RUN_STATUSES} code={run.status} />
                        </Folded>
                      </td>
                      <td className={cn('whitespace-nowrap', FOLDS)}>{payDay(run)}</td>
                      <td className={cn('whitespace-nowrap', FOLDS)}>
                        {run.paid} of {run.count}
                      </td>
                      <td className="text-right">
                        <MoneyList amounts={run.totals} />
                      </td>
                      <td className={FOLDS}>
                        <Status of={RUN_STATUSES} code={run.status} />
                      </td>
                    </tr>
                  ))}
                </Table>
              ) : (
                <Empty title="No pay runs yet">
                  Start the payroll of a month, or pay a list from a spreadsheet.
                </Empty>
              )}
            </Panel>
            <PayrollDialog open={starting} onClose={() => setStarting(false)} runs={rows} />
          </>
        )}
      </Load>
    </>
  );
}

const payDay = ({ payOn, finishedAt }: Runs[number]): string =>
  payOn ? formatDate(payOn) : finishedAt ? formatDate(finishedAt) : 'Once approved';

function PayrollDialog({ open, onClose, runs }: { open: boolean; onClose: () => void; runs: Runs }) {
  const navigate = useNavigate();
  const [period, setPeriod] = useState(today().slice(0, 7));
  const [funding, setFunding] = useFunding();
  const before = runs.filter(
    (run) => run.kind === 'payroll' && run.period === period && run.status !== 'cancelled',
  );
  return (
    <FormDialog
      open={open}
      onClose={onClose}
      title="Start payroll"
      submit="Prepare"
      action={() =>
        api<StartedPayroll>('/v1/runs/payroll', {
          body: {
            period,
            payOn: funding.payOn,
            useBalances: funding.useBalances,
            funding: funding.funding ?? undefined,
          },
        })
      }
      done={({ leftOut }) =>
        leftOut.length ? `Another run of this month pays ${listed(leftOut)} already.` : null
      }
      onDone={(run) => void navigate(`/app/runs/${run.id}`)}
    >
      <Field label="Month" hint="Everybody whose contract covers any part of it is put on the list.">
        {(props) => (
          <Input
            {...props}
            type="month"
            required
            value={period}
            onChange={(event) => setPeriod(event.target.value)}
          />
        )}
      </Field>
      {before.length > 0 && (
        <Notice tone="warn" title={`There already is a payroll for ${formatMonth(period)}`}>
          {before.map((run) => run.reference).join(', ')}. Whoever is on it is left out of this one, so that
          nobody is paid twice.
        </Notice>
      )}
      <FundingFields value={funding} onChange={setFunding} />
      <p className="text-sm text-muted">
        You get a draft first: add bonuses, leave somebody out, and see what it costs before you send it for
        approval.
      </p>
    </FormDialog>
  );
}
