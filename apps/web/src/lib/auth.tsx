import type { User } from '@payvoy/api/contract';
import type { OrgKind } from '@payvoy/core';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { createContext, use, useCallback, useEffect, useMemo, type ReactNode } from 'react';
import { api, ApiError, setUnauthorizedHandler, storedToken, storeToken } from './api';

interface AuthState {
  user: User | null;
  loading: boolean;
  /** Prepares payments and invoices: not a read-only sign-in, and the organisation is active. */
  canWrite: boolean;
  isAdmin: boolean;
  signIn(token: string, user: User): void;
  signOut(): Promise<void>;
  is(...kinds: OrgKind[]): boolean;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const me = useQuery({
    queryKey: ['me'],
    queryFn: () => api<User>('/v1/auth/me'),
    enabled: Boolean(storedToken()),
    // Only the server can end a session. When it cannot be reached, keep asking instead of showing the sign-in page.
    retry: (_, error) => !(error instanceof ApiError && error.status >= 400 && error.status < 500),
    retryDelay: (attempt) => Math.min(1000 * 2 ** attempt, 5000),
    staleTime: 60_000,
  });

  const clear = useCallback(() => {
    storeToken(null);
    // Keep the `['me']` query itself: clearing it too would detach this provider from the cache, and the
    // signed-out state would never reach the screen.
    queryClient.setQueryData(['me'], null);
    queryClient.removeQueries({ queryKey: ['api'] });
    queryClient.getMutationCache().clear();
  }, [queryClient]);

  useEffect(() => {
    setUnauthorizedHandler(clear);
    return () => setUnauthorizedHandler(null);
  }, [clear]);

  const value = useMemo<AuthState>(() => {
    const user = storedToken() ? (me.data ?? null) : null;
    const canWrite = Boolean(user && user.role !== 'viewer' && user.organization.status === 'active');
    return {
      user,
      loading: Boolean(storedToken()) && me.isPending,
      canWrite,
      isAdmin: canWrite && user?.role === 'admin',
      signIn(token, profile) {
        storeToken(token);
        queryClient.removeQueries({ queryKey: ['api'] });
        queryClient.setQueryData(['me'], profile);
      },
      async signOut() {
        // Revokes the session on the server, so a copied token stops working too.
        await api('/v1/auth/logout', { method: 'POST' }).catch(() => undefined);
        clear();
      },
      is: (...kinds) => Boolean(user && kinds.includes(user.organization.kind)),
    };
  }, [me.data, me.isPending, queryClient, clear]);

  return <AuthContext value={value}>{children}</AuthContext>;
}

export function useAuth(): AuthState {
  const context = use(AuthContext);
  if (!context) throw new Error('useAuth must be used inside AuthProvider');
  return context;
}

/** For pages that only open to somebody who is signed in. */
export function useUser(): User {
  const { user } = useAuth();
  if (!user) throw new Error('This page needs a signed-in user');
  return user;
}
