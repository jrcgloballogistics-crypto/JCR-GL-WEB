import { useState, type FormEvent } from 'react';
import { Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { AlertCircle, Eye, EyeOff, FileText, LockKeyhole, ReceiptText, Truck } from 'lucide-react';
import { ApiError, errorMessage } from '@/lib/api';
import { safeNext, useAuth } from '@/lib/auth';
import { Button, Field, Input, Spinner } from '@/components/ui';

export function LoginPage() {
  const { status, login } = useAuth();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const next = safeNext(params.get('next'));
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (status === 'in') return <Navigate to={next} replace />;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setError(null);
    if (!email.trim() || !password) { setError('Enter your email and password.'); return; }
    setBusy(true);
    try {
      await login(email.trim(), password);
      setPassword('');
      navigate(next, { replace: true });
    } catch (err) {
      setError(err instanceof ApiError && err.code === 'invalid_credentials' ? 'Invalid email or password.' : errorMessage(err));
      setBusy(false);
    }
  }

  return (
    <div className="flex min-h-dvh bg-slate-50">
      {/* brand panel (desktop) */}
      <aside className="relative hidden w-[44%] max-w-xl flex-col justify-between overflow-hidden bg-navy-900 p-10 text-navy-100 lg:flex">
        <div className="flex items-center gap-3">
          <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-white text-navy-900"><Truck className="h-6 w-6" /></span>
          <div>
            <p className="text-lg font-semibold tracking-tight text-white">Transport Management</p>
            <p className="text-xs uppercase tracking-[0.12em] text-navy-300">Transport Management</p>
          </div>
        </div>
        <div className="space-y-6">
          <h2 className="text-3xl font-semibold leading-tight text-white">LRs, trips, billing and accounts in one place.</h2>
          <ul className="space-y-3 text-sm text-navy-200">
            <li className="flex items-center gap-3"><FileText className="h-4 w-4 text-navy-300" />LR / bilty entry and PDF copies</li>
            <li className="flex items-center gap-3"><ReceiptText className="h-4 w-4 text-navy-300" />GST invoices, receipts and party ledgers</li>
            <li className="flex items-center gap-3"><Truck className="h-4 w-4 text-navy-300" />Vehicle trips, expenses and vendor payments</li>
          </ul>
        </div>
        <p className="text-xs text-navy-400">Private system. Authorised owner access only.</p>
      </aside>

      {/* form */}
      <main className="flex flex-1 items-center justify-center px-4 py-10 sm:px-6">
        <div className="w-full max-w-sm">
          <div className="mb-8 flex items-center gap-3 lg:hidden">
            <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-navy-900 text-white"><Truck className="h-6 w-6" /></span>
            <div>
              <p className="text-lg font-semibold tracking-tight text-navy-900">Transport Management</p>
              <p className="text-xs uppercase tracking-[0.12em] text-slate-500">Transport Management</p>
            </div>
          </div>

          <div className="card p-6 sm:p-8">
            <div className="mb-6">
              <h1 className="flex items-center gap-2 text-xl font-semibold text-slate-900"><LockKeyhole className="h-5 w-5 text-navy-700" />Log in</h1>
              <p className="mt-1 text-sm text-slate-500">Use the owner email and password.</p>
            </div>

            {status === 'checking' ? (
              <div className="flex justify-center py-8"><Spinner className="h-6 w-6" /></div>
            ) : (
              <form onSubmit={submit} noValidate className="space-y-4">
                <Field label="Email">
                  <Input type="email" name="email" autoComplete="username" inputMode="email" autoFocus required
                    value={email} onChange={(e) => setEmail(e.target.value)} invalid={!!error} disabled={busy} />
                </Field>
                <Field label="Password">
                  <div className="relative">
                    <Input type={show ? 'text' : 'password'} name="password" autoComplete="current-password" required className="pr-10"
                      value={password} onChange={(e) => setPassword(e.target.value)} invalid={!!error} disabled={busy} />
                    <button type="button" onClick={() => setShow((s) => !s)} aria-label={show ? 'Hide password' : 'Show password'} aria-pressed={show}
                      className="absolute inset-y-0 right-0 flex w-10 items-center justify-center rounded-r-lg text-slate-500 hover:text-slate-800">
                      {show ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </Field>

                {error && (
                  <p role="alert" className="flex items-start gap-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 ring-1 ring-red-200">
                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />{error}
                  </p>
                )}

                <Button type="submit" className="h-10 w-full" loading={busy}>{busy ? 'Logging in…' : 'Log in'}</Button>
              </form>
            )}
          </div>
          <p className="mt-6 text-center text-xs text-slate-400">Forgot the login? It is set by the server owner in the environment settings.</p>
        </div>
      </main>
    </div>
  );
}
