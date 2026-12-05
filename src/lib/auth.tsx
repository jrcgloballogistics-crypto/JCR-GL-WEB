/**
 * Owner login (single owner; the email / password are server environment variables).
 * The session is an HttpOnly cookie: this code never reads it. It only asks the server
 * "am I logged in?" (GET /api/auth/me) on start and after every page refresh.
 *
 * `useAccess()` stays for the screens: the logged-in owner can do everything.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { ApiError, get, post, UNAUTHORIZED_EVENT } from '@/lib/api';
import { Spinner } from '@/components/ui';

export type Permission =
  | 'parties.write' | 'vehicles.write' | 'drivers.write' | 'materials.write' | 'destinations.write' | 'vendors.write'
  | 'lr.write' | 'finance.read' | 'finance.write' | 'settings.write' | 'records.delete';

export function useAccess() {
  return { owner: true, can: (_p: Permission) => true };
}

type Status = 'checking' | 'in' | 'out' | 'error';
interface AuthState {
  status: Status;
  /** why the session check failed (server down / not configured) */
  problem: string | null;
  login: (email: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  recheck: () => void;
}

const AuthCtx = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const [status, setStatus] = useState<Status>('checking');
  const [problem, setProblem] = useState<string | null>(null);

  const check = useCallback(async () => {
    setStatus('checking');
    try {
      await get('/auth/me');
      setProblem(null);
      setStatus('in');
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) { setProblem(null); setStatus('out'); return; }
      setProblem((e as Error).message);
      setStatus('error');
    }
  }, []);

  useEffect(() => { void check(); }, [check]);

  // any data call answering 401 => the session is over: drop cached business data, show login
  useEffect(() => {
    const h = () => { qc.clear(); setStatus('out'); };
    window.addEventListener(UNAUTHORIZED_EVENT, h);
    return () => window.removeEventListener(UNAUTHORIZED_EVENT, h);
  }, [qc]);

  const login = useCallback(async (email: string, password: string) => {
    await post('/auth/login', { email, password });
    qc.clear();
    setProblem(null);
    setStatus('in');
  }, [qc]);

  const logout = useCallback(async () => {
    try { await post('/auth/logout'); } finally {
      qc.clear();
      setStatus('out');
    }
  }, [qc]);

  const value = useMemo(() => ({ status, problem, login, logout, recheck: () => void check() }), [status, problem, login, logout, check]);
  return <AuthCtx.Provider value={value}>{children}</AuthCtx.Provider>;
}

export function useAuth() {
  const v = useContext(AuthCtx);
  if (!v) throw new Error('useAuth must be used inside <AuthProvider>');
  return v;
}

/** Only a safe, same-site path may be used as the "go back to" target after login. */
export function safeNext(next: string | null | undefined) {
  if (!next || !next.startsWith('/') || next.startsWith('//') || next.startsWith('/\\') || next.startsWith('/login')) return '/';
  return next;
}

function FullPageMessage({ children }: { children: ReactNode }) {
  return <div className="flex min-h-dvh items-center justify-center bg-slate-50 p-6 text-center text-sm text-slate-600">{children}</div>;
}

/** Wraps every internal page: nothing renders (and no data is requested) until the session is confirmed. */
export function RequireAuth({ children }: { children: ReactNode }) {
  const { status, problem, recheck } = useAuth();
  const loc = useLocation();
  if (status === 'checking') return <FullPageMessage><Spinner className="h-6 w-6" /></FullPageMessage>;
  if (status === 'error') {
    return (
      <FullPageMessage>
        <div className="space-y-3">
          <p>{problem ?? 'Cannot reach the server.'}</p>
          <button className="font-medium text-navy-700 underline" onClick={recheck}>Try again</button>
        </div>
      </FullPageMessage>
    );
  }
  if (status === 'out') {
    const back = loc.pathname + loc.search;
    return <Navigate to={back === '/' ? '/login' : `/login?next=${encodeURIComponent(back)}`} replace />;
  }
  return <>{children}</>;
}
