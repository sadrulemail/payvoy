import type { Home } from '@payvoy/api/contract';
import {
  ArrowLeftRight,
  BadgeCheck,
  Building2,
  CalendarClock,
  FileInput,
  FileOutput,
  Handshake,
  House,
  Landmark,
  LogOut,
  Menu,
  ScanSearch,
  Send,
  Settings,
  UserRound,
  Users,
  Wallet,
  X,
  type LucideIcon,
} from 'lucide-react';
import { Suspense, useState } from 'react';
import { Link, Navigate, NavLink, Outlet, useLocation } from 'react-router';
import { useAuth, useUser } from '../lib/auth';
import { useApi, useMeta } from '../lib/data';
import { FirstPassword } from '../pages/app/first-password';
import { Logo } from './logo';
import { SkipLink, ThemeButton, useScroll } from './site-layout';
import { cn, Loading, Notice } from './ui';

interface Item {
  to: string;
  label: string;
  icon: LucideIcon;
  /** How many things wait here for this person. */
  count?: number;
}
interface Group {
  title: string | null;
  items: Item[];
}

const useHome = () => useApi<Home>(useAuth().user ? '/v1/home' : null, { refetchMs: 30_000 }).data;

function useGroups(): Group[] {
  const { is } = useAuth();
  const home = useHome();
  const settings: Item = { to: '/app/settings', label: 'Settings', icon: Settings };
  if (is('operator')) {
    const queues = home?.kind === 'operator' ? home.queues : null;
    return [
      {
        title: null,
        items: [
          { to: '/app', label: 'Overview', icon: House },
          {
            to: '/app/organisations',
            label: 'Organisations',
            icon: Building2,
            count: queues?.review ?? 0,
          },
          { to: '/app/screening', label: 'Screening', icon: ScanSearch, count: queues?.hits ?? 0 },
        ],
      },
      { title: null, items: [settings] },
    ];
  }
  if (is('maker')) {
    return [{ title: null, items: [{ to: '/app', label: 'Desk', icon: House }, settings] }];
  }
  const todo = home?.kind === 'account' && home.opened ? home.todo : null;
  const escrow: Item = {
    to: '/app/escrow',
    label: 'Escrow',
    icon: Handshake,
    count: todo?.deals.length ?? 0,
  };
  const approvals: Item = {
    to: '/app/approvals',
    label: 'Approvals',
    icon: BadgeCheck,
    count: todo?.approvals.yours ?? 0,
  };
  const records: Item = { to: '/app/records', label: 'Records', icon: Landmark };
  if (is('arbiter')) {
    const waiting = home?.kind === 'arbiter' ? home.deals.filter((deal) => deal.yourMove.length).length : 0;
    return [
      {
        title: null,
        items: [{ to: '/app', label: 'Cases', icon: House, count: waiting }, records, settings],
      },
    ];
  }
  const invoices: Item = { to: '/app/invoices', label: 'Invoices', icon: FileOutput };
  const convert: Item = { to: '/app/convert', label: 'Convert', icon: ArrowLeftRight };
  if (is('person')) {
    return [
      {
        title: null,
        items: [
          { to: '/app', label: 'Home', icon: House },
          { to: '/app/my-pay', label: 'My pay', icon: Wallet },
          approvals,
        ],
      },
      {
        title: 'Money',
        items: [
          { to: '/app/pay', label: 'Send money', icon: Send },
          { to: '/app/payees', label: 'Payees', icon: UserRound },
          invoices,
          escrow,
          convert,
        ],
      },
      { title: 'Office', items: [records, settings] },
    ];
  }
  return [
    { title: null, items: [{ to: '/app', label: 'Home', icon: House }, approvals] },
    {
      title: 'Money out',
      items: [
        {
          to: '/app/bills',
          label: 'Bills',
          icon: FileInput,
          count: (todo?.bills.overdue ?? 0) + (todo?.bills.soon ?? 0),
        },
        { to: '/app/pay', label: 'New payment', icon: Send },
        { to: '/app/payees', label: 'Payees', icon: UserRound },
        { to: '/app/runs', label: 'Pay runs', icon: CalendarClock },
        { to: '/app/people', label: 'People', icon: Users },
      ],
    },
    { title: 'Money in', items: [invoices, escrow] },
    { title: 'Office', items: [convert, records, settings] },
  ];
}

function Rail({ onNavigate }: { onNavigate?: () => void }) {
  const user = useUser();
  const { signOut } = useAuth();
  const groups = useGroups();
  return (
    <div className="flex h-full flex-col overflow-y-auto bg-rail text-[#f3f1f8]">
      <Link to="/" className="px-5 pt-5 pb-4" aria-label="Payvoy, start page">
        <Logo />
      </Link>
      <nav aria-label="Workspace" className="flex-1 px-3 pb-6">
        {groups.map((group, index) => (
          <div key={index} className={index ? 'mt-5' : undefined}>
            {group.title && <p className="px-3 pb-1 text-xs font-semibold text-[#a9a2bb]">{group.title}</p>}
            {group.items.map(({ to, label, icon: Icon, count }) => (
              <NavLink
                key={to}
                to={to}
                end={to === '/app'}
                onClick={onNavigate}
                className={({ isActive }) =>
                  cn(
                    'relative flex items-center gap-3 rounded-md px-3 py-2 text-[0.9375rem] font-medium focus-visible:outline-brand',
                    isActive
                      ? 'bg-white/10 before:absolute before:top-2 before:bottom-2 before:left-0 before:w-1 before:rounded-full before:bg-brand'
                      : 'text-[#cfc9dd] hover:bg-white/5 hover:text-white',
                  )
                }
              >
                <Icon className="size-[1.125rem] shrink-0" aria-hidden />
                <span className="flex-1">{label}</span>
                {!!count && (
                  <span className="figures rounded bg-brand px-1.5 text-xs leading-5 font-bold text-on-brand">
                    {count}
                    <span className="sr-only"> waiting</span>
                  </span>
                )}
              </NavLink>
            ))}
          </div>
        ))}
      </nav>
      <div className="border-t border-white/15 px-5 py-4 text-sm">
        <p className="font-semibold">{user.organization.name}</p>
        <p className="text-[#a9a2bb]">
          {user.organization.kind === 'person' ? user.email : `${user.name}, ${user.roleLabel.toLowerCase()}`}
        </p>
        <div className="mt-2 -ml-2 flex items-center justify-between">
          <button
            type="button"
            onClick={() => void signOut()}
            className="flex items-center gap-2 rounded-md px-2 py-1.5 font-medium text-[#cfc9dd] hover:bg-white/10 hover:text-white focus-visible:outline-brand"
          >
            <LogOut className="size-4" aria-hidden /> Sign out
          </button>
          <ThemeButton className="text-[#cfc9dd] hover:bg-white/10 hover:text-white focus-visible:outline-brand" />
        </div>
      </div>
    </div>
  );
}

/** What everybody has to know about the account, on every page. */
function Alarms() {
  const home = useHome();
  if (home?.kind !== 'account' || !home.opened) return null;
  const { frozen, recovery } = home.organisation;
  const safety = (
    <Link to="/app/settings/safety" className="prose-link">
      Settings, Safety
    </Link>
  );
  return (
    <>
      {frozen && (
        <Notice tone="stop" className="mb-6" title="The account is frozen">
          No money leaves until administrators unfreeze it, under {safety}.
        </Notice>
      )}
      {recovery && (
        <Notice tone="stop" className="mb-6" title="Somebody is recovering this account with a new key">
          If it was not you, stop it now, under {safety}.
        </Notice>
      )}
    </>
  );
}

export default function AppLayout() {
  useScroll();
  const { user, loading } = useAuth();
  const { pathname, search } = useLocation();
  // The menu belongs to the page it was opened on: going to another one closes it.
  const [openOn, setOpenOn] = useState<string | null>(null);
  const open = openOn === pathname;
  const meta = useMeta().data;

  if (loading) return <Loading label="Opening your workspace" />;
  if (!user) return <Navigate to="/login" state={{ from: pathname + search }} replace />;
  if (user.mustChoosePassword) return <FirstPassword />;

  const { status, opened, kind } = user.organization;
  // Before the account is open, the first page itself says how things stand.
  const saidThere = pathname === '/app' && !opened && (kind === 'company' || kind === 'person');
  return (
    <div className="min-h-dvh lg:grid lg:grid-cols-[15.5rem_minmax(0,1fr)]">
      <SkipLink />
      <aside className="no-print sticky top-0 hidden h-dvh lg:block">
        <Rail />
      </aside>
      <header className="no-print sticky top-0 z-30 flex h-14 items-center justify-between bg-rail px-4 text-white lg:hidden">
        <Link to="/app" aria-label="Payvoy, home">
          <Logo />
        </Link>
        <button
          type="button"
          onClick={() => setOpenOn(pathname)}
          aria-label="Open the menu"
          className="-mr-2 rounded-md p-2 focus-visible:outline-brand"
        >
          <Menu className="size-6" />
        </button>
      </header>
      {open && (
        <div className="fixed inset-0 z-40 lg:hidden" role="dialog" aria-modal="true" aria-label="Menu">
          <button
            type="button"
            className="absolute inset-0 bg-black/50"
            aria-label="Close the menu"
            onClick={() => setOpenOn(null)}
          />
          <div className="absolute inset-y-0 left-0 w-72 max-w-[85vw]">
            <Rail onNavigate={() => setOpenOn(null)} />
            <button
              type="button"
              onClick={() => setOpenOn(null)}
              aria-label="Close the menu"
              className="absolute top-3 right-3 rounded-md p-2 text-white hover:bg-white/10"
            >
              <X className="size-5" />
            </button>
          </div>
        </div>
      )}

      <main id="content" className="min-w-0 px-4 py-6 sm:px-8 sm:py-8">
        <div className="mx-auto max-w-6xl">
          {status !== 'active' && !saidThere && (
            <Notice
              tone="warn"
              className="mb-6"
              title={
                status === 'review'
                  ? 'Payvoy is still checking your sign-up'
                  : 'This organisation is suspended at Payvoy'
              }
            >
              {status === 'review'
                ? 'You can look around. Paying and invoicing start once somebody at Payvoy has released your account.'
                : `You can read everything, but not prepare anything new here.${opened ? ' Your money stays under your own keys.' : ''}`}
            </Notice>
          )}
          <Alarms />
          <Suspense fallback={<Loading />}>
            <Outlet />
          </Suspense>
          {meta?.network.demo && (
            <p className="no-print mt-12 text-xs text-muted">
              {meta.network.name}: demo coins without value, made-up companies.
            </p>
          )}
        </div>
      </main>
    </div>
  );
}
