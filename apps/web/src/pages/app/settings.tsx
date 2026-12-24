import type { Account } from '@payvoy/api/contract';
import type { OrgKind } from '@payvoy/core';
import { Link, useNavigate, useParams } from 'react-router';
import { Load, Notice, PageHeader, Tabs } from '../../components/ui';
import { useAuth, useUser } from '../../lib/auth';
import { useApi } from '../../lib/data';
import { Agents } from './settings/agents';
import { Connections } from './settings/connections';
import { Profile } from './settings/profile';
import { Rules } from './settings/rules';
import { Safety } from './settings/safety';
import { SignIn } from './settings/sign-in';
import { Team } from './settings/team';

const VIEWS = {
  team: 'People and keys',
  rules: 'Approval rules',
  safety: 'Safety',
  agents: 'Agents',
  connections: 'Connections',
  profile: 'Details',
  'sign-in': 'Sign-in',
} as const;
type View = keyof typeof VIEWS;

/** What each kind of organisation can set. Only companies and people have an account with money in it. */
const VIEWS_OF: Record<OrgKind, View[]> = {
  company: ['team', 'rules', 'safety', 'agents', 'connections', 'profile', 'sign-in'],
  person: ['team', 'safety', 'agents', 'connections', 'profile', 'sign-in'],
  arbiter: ['team', 'connections', 'profile', 'sign-in'],
  maker: ['team', 'connections', 'profile', 'sign-in'],
  operator: ['team', 'sign-in'],
};

export default function SettingsPage() {
  const navigate = useNavigate();
  const { view } = useParams();
  const { isAdmin } = useAuth();
  const { kind } = useUser().organization;
  const account = useApi<Account>('/v1/account', { refetchMs: 30_000 });
  // The keys of programs are for administrators only, also to look at.
  const views = VIEWS_OF[kind].filter((id) => isAdmin || id !== 'connections');
  const shown = views.find((id) => id === view) ?? views[0]!;
  return (
    <>
      <PageHeader title="Settings" />
      <Tabs<View>
        label="Settings"
        value={shown}
        tabs={views.map((id) => ({ id, label: id === 'team' && kind === 'person' ? 'Your key' : VIEWS[id] }))}
        onChange={(id) => void navigate(`/app/settings/${id}`)}
      />
      <Load query={account}>
        {(data) => (
          <div className="space-y-6">
            <Waiting account={data} />
            {shown === 'team' && <Team account={data} />}
            {shown === 'rules' && <Rules account={data} />}
            {shown === 'safety' && <Safety account={data} />}
            {shown === 'agents' && <Agents />}
            {shown === 'connections' && <Connections />}
            {shown === 'profile' && <Profile account={data} />}
            {shown === 'sign-in' && <SignIn />}
          </div>
        )}
      </Load>
    </>
  );
}

/** Changes that somebody prepared and that do not count yet. */
const Waiting = ({ account }: { account: Account }) =>
  account.waiting.length > 0 && (
    <Notice tone="warn" title="Not in force yet: these changes wait for approval">
      <ul>
        {account.waiting.map(({ id, title }) => (
          <li key={id}>
            <Link to={`/app/approvals/${id}`} className="prose-link">
              {title}
            </Link>
          </li>
        ))}
      </ul>
    </Notice>
  );
