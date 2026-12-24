import type { Deals } from '@payvoy/api/contract';
import { FilePlus } from 'lucide-react';
import { DealTable } from '../../components/lists';
import { Empty, LinkButton, Load, PageHeader, Panel } from '../../components/ui';
import { useAuth } from '../../lib/auth';
import { useApi } from '../../lib/data';

/** Deals with money held in the middle. */
export default function EscrowPage() {
  const deals = useApi<Deals>('/v1/escrow/deals', { refetchMs: 20_000 });
  const { canWrite, is } = useAuth();
  return (
    <>
      <PageHeader
        title="Escrow"
        description="The money for each milestone waits in the contract until the work is accepted. Neither side holds it."
        actions={
          canWrite &&
          is('company', 'person') && (
            <LinkButton to="/app/escrow/new">
              <FilePlus className="size-4" aria-hidden /> Propose a deal
            </LinkButton>
          )
        }
      />
      <Load query={deals}>
        {(rows) => {
          const open = rows.filter(({ status }) => status === 'proposed' || status === 'active');
          const done = rows.filter((deal) => !open.includes(deal));
          return (
            <div className="space-y-6">
              <Panel title="Running" flush>
                {open.length ? (
                  <DealTable deals={open} />
                ) : (
                  <Empty title="No running deal">
                    Use escrow when you pay for work that is delivered in steps, or with a partner you do not
                    know yet.
                  </Empty>
                )}
              </Panel>
              {done.length > 0 && (
                <Panel title="Finished" flush>
                  <DealTable deals={done} />
                </Panel>
              )}
            </div>
          );
        }}
      </Load>
    </>
  );
}
