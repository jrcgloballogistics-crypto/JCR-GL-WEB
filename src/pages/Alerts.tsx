import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { AlertOctagon, AlertTriangle, BellOff, CheckCircle2, Info } from 'lucide-react';
import { errorMessage, get, post } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { Button, Card, PageHeader, Spinner } from '@/components/ui';

interface Alert { key: string; kind: string; severity: 'high' | 'medium' | 'low'; title: string; detail: string; link: string }

const ICON = { high: <AlertOctagon className="h-4 w-4 text-red-600" />, medium: <AlertTriangle className="h-4 w-4 text-amber-600" />, low: <Info className="h-4 w-4 text-slate-500" /> };
const SEV_LABEL = { high: 'Urgent', medium: 'Attention', low: 'Info' };

export function useAlerts() {
  return useQuery({ queryKey: ['alerts'], queryFn: () => get<Alert[]>('/alerts'), refetchInterval: 5 * 60_000 });
}

const SEV_STYLE = { high: 'bg-red-50 ring-red-100', medium: 'bg-amber-50 ring-amber-100', low: 'bg-slate-100 ring-slate-200' };
const SEV_BADGE = { high: 'text-red-700', medium: 'text-amber-700', low: 'text-slate-500' };

export function AlertList({ limit, compact }: { limit?: number; compact?: boolean }) {
  const qc = useQueryClient();
  const { data, isLoading, error } = useAlerts();
  const [busy, setBusy] = useState<string | null>(null);
  async function resolve(a: Alert) {
    setBusy(a.key);
    try { await post('/alerts/resolve', { key: a.key }); toast.success('Marked as resolved'); qc.invalidateQueries({ queryKey: ['alerts'] }); }
    catch (e) { toast.error(errorMessage(e)); } finally { setBusy(null); }
  }
  if (isLoading) return <div className="flex justify-center py-8"><Spinner /></div>;
  if (error) return <p className="text-sm text-red-600">{errorMessage(error)}</p>;
  if (!data?.length) {
    return (
      <div className="flex h-full min-h-[10rem] flex-col items-center justify-center gap-2 text-center">
        <span className="rounded-full bg-emerald-50 p-3 text-emerald-600 ring-1 ring-inset ring-emerald-100"><CheckCircle2 className="h-6 w-6" /></span>
        <p className="font-semibold text-slate-800">All clear</p>
        <p className="max-w-xs text-sm text-slate-500">No pending billing, overdue invoices, expiring documents or vendor dues.</p>
      </div>
    );
  }
  const rows = limit ? data.slice(0, limit) : data;
  return (
    <ul className={compact ? 'space-y-2' : 'divide-y divide-slate-100'}>
      {rows.map((a) => (
        <li key={a.key} className={compact ? 'flex items-start gap-3 rounded-lg border border-slate-200 p-3 transition-colors hover:border-slate-300' : 'flex items-start gap-3 py-3 first:pt-0 last:pb-0'}>
          <span className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ring-1 ring-inset ${SEV_STYLE[a.severity]}`} title={SEV_LABEL[a.severity]}>{ICON[a.severity]}</span>
          <div className="min-w-0 flex-1">
            <Link to={a.link} className="text-sm font-medium leading-snug text-slate-800 hover:text-navy-700 hover:underline">{a.title}</Link>
            <p className="mt-0.5 text-xs leading-relaxed text-slate-500">
              {!compact && <span className={`mr-1.5 font-semibold ${SEV_BADGE[a.severity]}`}>{SEV_LABEL[a.severity]} ·</span>}
              {a.detail}
            </p>
          </div>
          <Button size="sm" variant="ghost" title="Mark resolved" loading={busy === a.key} icon={<BellOff className="h-4 w-4" />} onClick={() => resolve(a)} aria-label="Mark resolved" />
        </li>
      ))}
      {limit && data.length > limit && <li className="pt-1 text-center"><Link to="/alerts" className="card-link">+ {data.length - limit} more alerts</Link></li>}
    </ul>
  );
}

export function AlertsPage() {
  const qc = useQueryClient();
  const resolved = useQuery({ queryKey: ['alerts', 'resolved'], queryFn: () => get<{ alert_key: string; resolved_at: string; note: string | null }[]>('/alerts/resolved') });
  return (
    <div className="space-y-5">
      <PageHeader title="Alerts" subtitle="Pending billing, overdue invoices, expiring vehicle documents & licences, vendor dues, missing GSTIN, unfinished drafts." />
      <Card><AlertList /></Card>
      <Card title="Resolved alerts">
        {resolved.isLoading ? <Spinner /> : !resolved.data?.length ? <p className="text-sm text-slate-500">None.</p> : (
          <ul className="divide-y divide-slate-100 text-sm">
            {resolved.data.map((r) => (
              <li key={r.alert_key} className="flex items-center justify-between py-2">
                <span className="text-slate-600">{r.alert_key.split(':')[0]} · resolved {formatDateTime(r.resolved_at)}</span>
                <Button size="sm" variant="ghost" onClick={async () => { await post('/alerts/unresolve', { key: r.alert_key }); qc.invalidateQueries({ queryKey: ['alerts'] }); }}>Show again</Button>
              </li>
            ))}
          </ul>
        )}
        <p className="mt-2 text-xs text-slate-500">A resolved expiry alert comes back automatically when a new expiry date is entered, or when the situation changes.</p>
      </Card>
    </div>
  );
}
