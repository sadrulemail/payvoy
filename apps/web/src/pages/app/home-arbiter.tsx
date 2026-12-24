import type { DealSummary } from '@payvoy/api/contract';
import { DealTable } from '../../components/lists';
import { Empty, PageHeader, Panel } from '../../components/ui';
import { plural } from '../../lib/format';

/** An arbiter's desk: disputes to decide, then everything else they were named in. */
export function ArbiterHome({ deals }: { deals: DealSummary[] }) {
  const waiting = deals.filter((deal) => deal.yourMove.length > 0);
  const others = deals.filter((deal) => !deal.yourMove.length);
  return (
    <>
      <PageHeader
        title={waiting.length ? `${plural(waiting.length, 'dispute')} to decide` : 'No dispute waits for you'}
        description="Two parties chose you to decide if they cannot agree. If you do not answer in time, the split they agreed at the start applies."
      />
      <div className="space-y-6">
        {waiting.length > 0 && (
          <Panel title="Waiting for your decision" flush>
            <DealTable deals={waiting} />
          </Panel>
        )}
        <Panel title="Other deals you are named in" flush>
          {others.length ? (
            <DealTable deals={others} />
          ) : (
            <Empty title="None">Deals appear here as soon as both parties have agreed on you.</Empty>
          )}
        </Panel>
      </div>
    </>
  );
}
