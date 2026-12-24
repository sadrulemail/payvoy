import './index.css';
import { QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { lazy, StrictMode, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, Navigate, RouterProvider, useRouteError } from 'react-router';
import AppLayout from './components/app-layout';
import SiteLayout from './components/site-layout';
import { Button, Heading, LinkButton } from './components/ui';
import { ApiError } from './lib/api';
import { AuthProvider } from './lib/auth';
import { ToastProvider, useMeta } from './lib/data';

const RELOADED = 'payvoy.reloaded';

/**
 * A new version replaces the files of all pages. A tab that was open meanwhile asks for a file that is gone; it loads
 * itself again and is up to date. If that does not help, or there is no connection, <Broken /> says what to do.
 */
const page = (load: () => Promise<{ default: React.ComponentType }>) => {
  const Page = lazy(async () => {
    try {
      return await load();
    } catch (error) {
      const connected = await fetch('/', { method: 'HEAD', cache: 'no-store' }).then(
        ({ ok }) => ok,
        () => false,
      );
      if (!connected || Date.now() - Number(sessionStorage.getItem(RELOADED)) < 60_000) throw error;
      sessionStorage.setItem(RELOADED, String(Date.now()));
      window.location.reload();
      return new Promise<never>(() => undefined);
    }
  });
  return <Page />;
};

const NotFound = () => (
  <div className="mx-auto max-w-xl px-5 py-24">
    <Heading className="text-3xl">There is nothing at this address</Heading>
    <p className="mt-3 text-muted">The link may be old, or a letter got lost on the way.</p>
    <LinkButton to="/" className="mt-6">
      Go to the start page
    </LinkButton>
  </div>
);

/** A page that crashed or could not be loaded. */
function Broken() {
  const error = useRouteError();
  console.error(error);
  return (
    <div className="mx-auto max-w-xl px-5 py-24">
      <Heading className="text-3xl">This page could not be shown</Heading>
      <p className="mt-3 text-muted">
        Nothing was sent or signed. Load the page again; if it keeps happening, tell whoever runs this Payvoy.
      </p>
      <Button className="mt-6" onClick={() => window.location.reload()}>
        Load again
      </Button>
    </div>
  );
}

/** The API refuses everything while its books and the chain do not agree. Then that is all there is to show. */
const isStopped = (error: unknown): error is ApiError =>
  error instanceof ApiError && error.code === 'CHAIN_CHANGED';
function Working({ children }: { children: ReactNode }) {
  const { error } = useMeta();
  if (!isStopped(error)) return children;
  return (
    <div className="mx-auto max-w-xl px-5 py-24">
      <Heading className="text-3xl">Payvoy has stopped</Heading>
      <p className="mt-3 text-muted">{error.message}</p>
      <Button className="mt-6" onClick={() => window.location.reload()}>
        Load again
      </Button>
    </div>
  );
}

const router = createBrowserRouter([
  {
    element: <SiteLayout />,
    errorElement: <Broken />,
    children: [
      { path: '/', element: page(() => import('./pages/public/home')) },
      { path: '/pay/:token', element: page(() => import('./pages/public/pay')) },
      { path: '/verify/:id?', element: page(() => import('./pages/public/verify')) },
      { path: '/record', element: page(() => import('./pages/public/record')) },
      { path: '/developers', element: page(() => import('./pages/public/developers')) },
      { path: '/login', element: page(() => import('./pages/public/login')) },
      { path: '/signup', element: page(() => import('./pages/public/signup')) },
      { path: '*', element: <NotFound /> },
    ],
  },
  {
    path: '/app',
    element: <AppLayout />,
    errorElement: <Broken />,
    children: [
      { index: true, element: page(() => import('./pages/app/home')) },
      { path: 'approvals', element: page(() => import('./pages/app/approvals')) },
      { path: 'approvals/:id', element: page(() => import('./pages/app/order')) },
      { path: 'pay', element: page(() => import('./pages/app/pay')) },
      { path: 'bills', element: page(() => import('./pages/app/bills')) },
      { path: 'bills/:id', element: page(() => import('./pages/app/bill')) },
      { path: 'payees', element: page(() => import('./pages/app/payees')) },
      { path: 'payees/:id', element: page(() => import('./pages/app/payee')) },
      { path: 'runs', element: page(() => import('./pages/app/runs')) },
      { path: 'runs/batch', element: page(() => import('./pages/app/batch')) },
      { path: 'runs/:id', element: page(() => import('./pages/app/run')) },
      { path: 'people', element: page(() => import('./pages/app/people')) },
      { path: 'my-pay', element: page(() => import('./pages/app/my-pay')) },
      { path: 'invoices', element: page(() => import('./pages/app/invoices')) },
      { path: 'invoices/new', element: page(() => import('./pages/app/invoice-new')) },
      { path: 'invoices/:id', element: page(() => import('./pages/app/invoice')) },
      { path: 'escrow', element: page(() => import('./pages/app/escrow')) },
      { path: 'escrow/new', element: page(() => import('./pages/app/deal-new')) },
      { path: 'escrow/:id', element: page(() => import('./pages/app/deal')) },
      { path: 'convert', element: page(() => import('./pages/app/convert')) },
      { path: 'records/:view?', element: page(() => import('./pages/app/records')) },
      { path: 'settings/:view?', element: page(() => import('./pages/app/settings')) },
      { path: 'organisations', element: page(() => import('./pages/app/organisations')) },
      { path: 'screening', element: page(() => import('./pages/app/screening')) },
      { path: '*', element: <Navigate to="/app" replace /> },
    ],
  },
]);

const queryClient = new QueryClient({
  queryCache: new QueryCache({
    // Whichever question got that answer: `Working` looks at this one.
    onError: (error, { queryKey: [name] }) => {
      if (isStopped(error) && name !== 'meta') void queryClient.invalidateQueries({ queryKey: ['meta'] });
    },
  }),
  defaultOptions: {
    queries: {
      staleTime: 5_000,
      // A refusal does not change by asking again; a broken connection may.
      retry: (failures, error) => failures < 2 && !(error instanceof ApiError && error.status >= 400),
    },
  },
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <AuthProvider>
          <Working>
            <RouterProvider router={router} />
          </Working>
        </AuthProvider>
      </ToastProvider>
    </QueryClientProvider>
  </StrictMode>,
);
