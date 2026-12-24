import { Menu, Moon, Sun, X } from 'lucide-react';
import { Suspense, useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router';
import { useAuth } from '../lib/auth';
import { useMeta, useTheme } from '../lib/data';
import { Logo } from './logo';
import { cn, LinkButton, Loading } from './ui';

const LINKS = [
  ['/#areas', 'What it does'],
  ['/verify', 'Check a receipt'],
  ['/record', 'Public record'],
  ['/developers', 'Developers'],
] as const;

export function ThemeButton({ className }: { className?: string }) {
  const { theme, toggle } = useTheme();
  const Icon = theme === 'dark' ? Sun : Moon;
  return (
    <button
      type="button"
      onClick={toggle}
      className={cn('rounded-md p-2 text-muted hover:bg-sunken hover:text-ink', className)}
      aria-label={theme === 'dark' ? 'Use light colours' : 'Use dark colours'}
    >
      <Icon className="size-5" />
    </button>
  );
}

/** The first stop of the Tab key: past the menu, straight to the page. */
export const SkipLink = () => (
  <a
    href="#content"
    className="sr-only z-50 rounded bg-ink px-4 py-2 text-paper focus:not-sr-only focus:absolute focus:top-3 focus:left-3"
  >
    Skip to the content
  </a>
);

/** Starts every page at the top, or at the part its address names. */
export function useScroll() {
  const { pathname, hash } = useLocation();
  useEffect(() => {
    const target = hash ? document.getElementById(hash.slice(1)) : null;
    if (target) target.scrollIntoView();
    else window.scrollTo(0, 0);
  }, [pathname, hash]);
}

export default function SiteLayout() {
  useScroll();
  const { user } = useAuth();
  const meta = useMeta().data;
  const { pathname } = useLocation();
  // The menu belongs to the page it was opened on: going to another one closes it.
  const [openOn, setOpenOn] = useState<string | null>(null);
  const open = openOn === pathname;

  const account = user ? (
    <LinkButton to="/app" size="sm">
      Open workspace
    </LinkButton>
  ) : (
    <>
      <LinkButton to="/login" variant="ghost" size="sm">
        Sign in
      </LinkButton>
      <LinkButton to="/signup" size="sm">
        Open an account
      </LinkButton>
    </>
  );

  return (
    <div className="flex min-h-dvh flex-col">
      <SkipLink />
      <header className="no-print border-b border-line">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-6 px-5">
          <Link to="/" aria-label="Payvoy, start page">
            <Logo />
          </Link>
          <nav aria-label="Main" className="hidden items-center gap-7 md:flex">
            {LINKS.map(([to, label]) =>
              to.includes('#') ? (
                <Link key={to} to={to} className="text-[0.9375rem] font-medium text-muted hover:text-ink">
                  {label}
                </Link>
              ) : (
                <NavLink
                  key={to}
                  to={to}
                  className={({ isActive }) =>
                    cn('text-[0.9375rem] font-medium hover:text-ink', isActive ? 'text-ink' : 'text-muted')
                  }
                >
                  {label}
                </NavLink>
              ),
            )}
          </nav>
          <div className="hidden items-center gap-1 md:flex">
            <ThemeButton className="mr-1" />
            {account}
          </div>
          <button
            type="button"
            className="-mr-2 rounded-md p-2 md:hidden"
            onClick={() => setOpenOn(open ? null : pathname)}
            aria-expanded={open}
            aria-label={open ? 'Close the menu' : 'Open the menu'}
          >
            {open ? <X className="size-6" /> : <Menu className="size-6" />}
          </button>
        </div>
        {open && (
          <nav aria-label="Main" className="border-t border-line px-5 pt-2 pb-5 md:hidden">
            {LINKS.map(([to, label]) => (
              <Link
                key={to}
                to={to}
                onClick={() => setOpenOn(null)}
                className="block border-b border-line py-3 font-medium"
              >
                {label}
              </Link>
            ))}
            <div className="mt-4 flex flex-wrap items-center gap-2">
              {account}
              <ThemeButton className="ml-auto" />
            </div>
          </nav>
        )}
      </header>

      <main id="content" className="flex-1">
        <Suspense fallback={<Loading />}>
          <Outlet />
        </Suspense>
      </main>

      <footer className="no-print border-t border-line">
        <div className="mx-auto flex max-w-6xl flex-wrap items-start justify-between gap-x-12 gap-y-6 px-5 py-10 text-sm text-muted">
          <div className="max-w-[46ch]">
            <Logo className="text-ink" />
            <p className="mt-3">
              {meta?.network.demo
                ? 'This is a demo network. Its coins have no value, and its companies and people are made up.'
                : 'Payvoy never holds your money: it sits in an account that only your own signatures can move.'}
            </p>
          </div>
          <nav aria-label="More" className="grid grid-cols-2 gap-x-12 gap-y-2">
            {LINKS.map(([to, label]) => (
              <Link key={to} to={to} className="hover:text-ink">
                {label}
              </Link>
            ))}
            <Link to="/login" className="hover:text-ink">
              Sign in
            </Link>
            <Link to="/signup" className="hover:text-ink">
              Open an account
            </Link>
          </nav>
        </div>
      </footer>
    </div>
  );
}
