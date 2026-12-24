import type { Anchors, PublicRecord, RecordCheck, RecordEntry, RecordProof } from '@payvoy/api/contract';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useState } from 'react';
import { CheckList } from '../../components/checks';
import { FormError } from '../../components/forms';
import { Hash } from '../../components/money';
import {
  Badge,
  Button,
  cn,
  Dialog,
  Empty,
  Facts,
  Field,
  Figure,
  Folded,
  FOLDS,
  Heading,
  Load,
  Notice,
  Panel,
  Select,
  Table,
} from '../../components/ui';
import { api, saveJson, withQuery } from '../../lib/api';
import { useAction, useApi } from '../../lib/data';
import { count, formatDateTime, plural } from '../../lib/format';
import { recordEntryMatches } from '../../lib/proofs';

const PAGE = 25;
const KINDS = [
  ['', 'Everything'],
  ['account', 'Accounts and their rules'],
  ['invoice', 'Invoices'],
  ['deal', 'Escrow deals'],
  ['milestone', 'Milestones'],
  ['conversion', 'Conversions'],
  ['platform', 'Payvoy’s own settings'],
] as const;

export default function RecordPage() {
  const [kind, setKind] = useState('');
  const [page, setPage] = useState(0);
  const [open, setOpen] = useState<RecordEntry | null>(null);
  const anchors = useApi<Anchors>('/v1/record/anchors?limit=5', { refetchMs: 30_000 });
  const entries = useApi<PublicRecord>(
    withQuery('/v1/record', { limit: PAGE, offset: page * PAGE, type: kind }),
    { keep: true },
  );

  return (
    <div className="mx-auto max-w-6xl px-5 py-12 sm:py-16">
      <Heading className="text-4xl">Public record</Heading>
      <p className="mt-3 max-w-[66ch] text-lg text-muted">
        Payvoy writes down everything it does, one entry after the other. Each entry contains the fingerprint
        of the one before, and about once a minute the latest fingerprints go on the chain. After that, nobody
        can change or remove an entry without it showing, not even Payvoy.
      </p>

      <Load query={anchors}>
        {(data) => (
          <div className="mt-10 grid gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] lg:items-start">
            <Panel>
              <div className="grid grid-cols-2 gap-6">
                <Figure label="Entries" value={count(data.events)} />
                <Figure label="Not on the chain yet" value={count(data.pending)} />
              </div>
              <CheckAll />
            </Panel>
            <Panel title="Latest fingerprints on the chain" flush>
              <Table caption="Latest fingerprints" head={['Entries', 'Fingerprint', 'Block', '~When']}>
                {data.anchors.map((anchor) => (
                  <tr key={anchor.root}>
                    <td className="figures">
                      {count(anchor.firstSeq)}
                      {anchor.lastSeq > anchor.firstSeq && ` to ${count(anchor.lastSeq)}`}
                    </td>
                    <td>
                      <Hash value={anchor.root} href={anchor.explorerUrl} />
                    </td>
                    <td className="figures">{count(anchor.blockNumber)}</td>
                    <td className={cn('whitespace-nowrap', FOLDS)}>{formatDateTime(anchor.createdAt)}</td>
                  </tr>
                ))}
              </Table>
            </Panel>
          </div>
        )}
      </Load>

      <Panel
        className="mt-6"
        flush
        title="What happened"
        description="Without names, and without entries that only concern one company, such as its payments."
        actions={
          <Field label="Show">
            {(props) => (
              <Select
                {...props}
                value={kind}
                onChange={(event) => {
                  setKind(event.target.value);
                  setPage(0);
                }}
              >
                {KINDS.map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        }
      >
        <Load query={entries}>
          {(rows) =>
            rows.length ? (
              <Table
                caption="Entries of the public record"
                head={['~No.', '~When', 'What', '~On the chain', '']}
              >
                {rows.map((entry) => (
                  <tr key={entry.id}>
                    <td className={cn('figures text-muted', FOLDS)}>{count(entry.seq)}</td>
                    <td className={cn('whitespace-nowrap', FOLDS)}>{formatDateTime(entry.at)}</td>
                    <td className="font-medium">
                      {entry.label}
                      <Folded>
                        No. {count(entry.seq)}, {formatDateTime(entry.at)}
                      </Folded>
                    </td>
                    <td className={FOLDS}>
                      {entry.anchor ? (
                        <Badge tone="stamp">Block {count(entry.anchor.blockNumber ?? 0)}</Badge>
                      ) : (
                        <Badge>In a moment</Badge>
                      )}
                    </td>
                    <td className="text-right">
                      <Button size="sm" variant="secondary" onClick={() => setOpen(entry)}>
                        Prove it
                      </Button>
                    </td>
                  </tr>
                ))}
              </Table>
            ) : (
              <Empty title="Nothing here yet">Choose another kind of entry.</Empty>
            )
          }
        </Load>
        <div className="flex items-center justify-end gap-2 border-t border-line px-5 py-3">
          <Button size="sm" variant="secondary" disabled={!page} onClick={() => setPage(page - 1)}>
            <ChevronLeft className="size-4" aria-hidden /> Newer
          </Button>
          <Button
            size="sm"
            variant="secondary"
            disabled={(entries.data?.length ?? 0) < PAGE}
            onClick={() => setPage(page + 1)}
          >
            Older <ChevronRight className="size-4" aria-hidden />
          </Button>
        </div>
      </Panel>

      <Dialog open={!!open} onClose={() => setOpen(null)} title={open?.label} wide>
        {open && <Proof id={open.id} />}
      </Dialog>
    </div>
  );
}

function CheckAll() {
  const [result, setResult] = useState<RecordCheck | null>(null);
  const check = useAction(() => api<RecordCheck>('/v1/record/verify'), { quiet: true, onDone: setResult });
  return (
    <div className="mt-6">
      <Button variant="secondary" onClick={() => check.mutate()} loading={check.isPending}>
        Work through the whole record
      </Button>
      {result && (
        <Notice
          className="mt-4"
          tone={result.ok ? 'ok' : 'stop'}
          title={
            result.ok
              ? `All ${count(result.count)} entries fit together`
              : `Entry ${count(result.brokenAt)} does not fit the ones before`
          }
        />
      )}
      <FormError error={check.error} />
    </div>
  );
}

function Proof({ id }: { id: string }) {
  const proof = useApi<RecordProof>(`/v1/record/${id}/proof`);
  return (
    <Load query={proof}>
      {(data) => {
        const own = recordEntryMatches(data);
        return (
          <>
            <CheckList
              items={[
                {
                  ok: own.hash,
                  title: 'The entry fits its fingerprint',
                  note: 'Worked out in your browser from the text below.',
                  wrong: {
                    title: 'The entry does not fit its fingerprint',
                    note: 'Worked out in your browser, the text below gives another one. Something was changed.',
                  },
                },
                data.root
                  ? {
                      ok: own.anchored,
                      title: 'The fingerprint is part of the one on the chain',
                      note: data.proof?.length ? (
                        <>
                          Over {plural(data.proof.length, 'step')} to <Hash value={data.root} />, also worked
                          out here.
                        </>
                      ) : (
                        'It is the only entry in it, so both are the same.'
                      ),
                      wrong: {
                        title: 'The fingerprint is not part of the one on the chain',
                        note: 'The steps lead to another one. The entry was changed or added later.',
                      },
                    }
                  : {
                      ok: null,
                      title: 'Not on the chain yet',
                      note: 'It follows within a minute or so.',
                      wrong: { title: 'Not on the chain' },
                    },
                ...(data.root
                  ? [
                      {
                        ok: data.confirmedByContract,
                        title: 'The contract confirms it, when asked with this proof',
                        wrong: { title: 'The contract does not confirm it' },
                      },
                    ]
                  : []),
              ]}
            />
            <Facts
              className="mt-5"
              items={[
                ['Entry', count(data.event.seq)],
                ['Time', formatDateTime(data.event.at)],
                ['Contract', <Hash value={data.chain.contract} />],
                ['Function', <span className="serial">{data.chain.function}</span>],
              ]}
            />
            <pre className="mt-5 max-h-72 overflow-auto rounded-md bg-sunken p-4 text-xs">
              {JSON.stringify(data.event, null, 2)}
            </pre>
            <Button
              variant="secondary"
              size="sm"
              className="mt-4"
              onClick={() => saveJson(data, `payvoy-entry-${data.event.seq}.json`)}
            >
              Save the proof
            </Button>
          </>
        );
      }}
    </Load>
  );
}
