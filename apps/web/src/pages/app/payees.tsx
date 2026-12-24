import type { Payees } from '@payvoy/api/contract';
import { BadgeCheck, UserPlus } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { AddPayee, Standing } from '../../components/payees';
import { Address } from '../../components/money';
import { Button, cn, Empty, FOLDS, Input, Load, PageHeader, Panel, Table } from '../../components/ui';
import { useAuth } from '../../lib/auth';
import { useApi } from '../../lib/data';
import { count, countryName, formatDate } from '../../lib/format';

export default function PayeesPage() {
  const payees = useApi<Payees>('/v1/payees');
  const { canWrite } = useAuth();
  const [adding, setAdding] = useState(false);
  const [text, setText] = useState('');
  const matches = (row: Payees[number]) =>
    `${row.name} ${row.address} ${countryName(row.country)}`
      .toLowerCase()
      .includes(text.trim().toLowerCase());
  return (
    <>
      <PageHeader
        title="Payees"
        description="Addresses that administrators have confirmed. The contract knows them too: a payment to any other address takes extra approvals."
        actions={
          canWrite && (
            <Button onClick={() => setAdding(true)}>
              <UserPlus className="size-4" aria-hidden /> Add a payee
            </Button>
          )
        }
      />
      <Load query={payees}>
        {(rows) => (
          <Panel flush>
            {rows.length ? (
              <>
                {rows.length > 8 && (
                  <div className="border-b border-line px-5 py-3">
                    <Input
                      type="search"
                      aria-label="Search payees"
                      placeholder="Search by name, address or country"
                      className="max-w-sm"
                      value={text}
                      onChange={(event) => setText(event.target.value)}
                    />
                  </div>
                )}
                <Table
                  caption="Payees"
                  head={['Name', '~Address', '~Paid in', 'Standing', '~>Payments', '~Last paid']}
                >
                  {rows.filter(matches).map((row) => (
                    <tr key={row.id}>
                      <td className="sm:min-w-44">
                        <Link to={`/app/payees/${row.id}`} className="font-medium hover:underline">
                          {row.name}
                        </Link>
                        {row.isCustomer && (
                          <>
                            {'\u00a0'}
                            <BadgeCheck
                              className="inline size-4 align-[-0.2em] text-ok"
                              aria-label="Payvoy customer"
                            />
                          </>
                        )}
                        <span className="block text-muted">{countryName(row.country)}</span>
                      </td>
                      <td className={FOLDS}>
                        <Address value={row.address} />
                      </td>
                      <td className={FOLDS}>{row.currency}</td>
                      <td>
                        <Standing payee={row} />
                      </td>
                      <td className={cn('figures text-right', FOLDS)}>{count(row.payments)}</td>
                      <td className={cn('whitespace-nowrap', FOLDS)}>
                        {row.lastPaidAt ? formatDate(row.lastPaidAt) : '–'}
                      </td>
                    </tr>
                  ))}
                </Table>
              </>
            ) : (
              <Empty title="The address book is empty">
                Add the suppliers and people you pay. Each address is checked and confirmed once.
              </Empty>
            )}
          </Panel>
        )}
      </Load>
      <AddPayee open={adding} onClose={() => setAdding(false)} />
    </>
  );
}
