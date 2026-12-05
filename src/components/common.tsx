import { useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import clsx from 'clsx';
import { Download, ExternalLink, MessageCircle, Printer } from 'lucide-react';
import type { TDocumentDefinitions } from 'pdfmake/interfaces';
import { downloadPdf, openPdf, printPdf, shareOnWhatsApp } from '@/lib/pdf';
import { errorMessage } from '@/lib/api';
import { addDays, financialYear, formatDate, formatINR, formatNumber, monthStartIST, todayIST } from '@/lib/format';
import { Button, Field, Input, Modal, Select, Textarea } from './ui';

// ---------------------------------------------------------------------------
export type RangePreset = 'today' | 'this_month' | 'last_month' | 'fy' | 'last_fy' | 'all' | 'custom';

export function presetRange(p: RangePreset, fyStart = 4): { from: string; to: string } {
  const today = todayIST();
  const [y, m] = today.split('-').map(Number);
  switch (p) {
    case 'today': return { from: today, to: today };
    case 'last_month': {
      const ly = m === 1 ? y - 1 : y; const lm = m === 1 ? 12 : m - 1;
      const last = new Date(Date.UTC(ly, lm, 0)).getUTCDate();
      return { from: `${ly}-${String(lm).padStart(2, '0')}-01`, to: `${ly}-${String(lm).padStart(2, '0')}-${last}` };
    }
    case 'fy': { const f = financialYear(today, fyStart); return { from: f.from, to: today }; }
    case 'last_fy': { const f = financialYear(addDays(financialYear(today, fyStart).from, -1), fyStart); return { from: f.from, to: f.to }; }
    case 'all': return { from: '', to: '' };
    default: return { from: monthStartIST(), to: today };
  }
}

export function DateRange({ value, onChange, allowAll = true }: { value: { from: string; to: string; preset: RangePreset }; onChange: (v: { from: string; to: string; preset: RangePreset }) => void; allowAll?: boolean }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Select value={value.preset} className="w-44" aria-label="Period" onChange={(e) => {
        const p = e.target.value as RangePreset;
        onChange(p === 'custom' ? { ...value, preset: p } : { ...presetRange(p), preset: p });
      }}>
        <option value="today">Today</option>
        <option value="this_month">This month</option>
        <option value="last_month">Last month</option>
        <option value="fy">This financial year</option>
        <option value="last_fy">Last financial year</option>
        {allowAll && <option value="all">All dates</option>}
        <option value="custom">Custom range</option>
      </Select>
      {value.preset === 'custom' && (
        <>
          <Input type="date" className="w-40" aria-label="From date" value={value.from} max={value.to || undefined} onChange={(e) => onChange({ ...value, from: e.target.value })} />
          <Input type="date" className="w-40" aria-label="To date" value={value.to} min={value.from || undefined} onChange={(e) => onChange({ ...value, to: e.target.value })} />
        </>
      )}
      {value.preset !== 'custom' && value.from && <span className="text-xs text-slate-500">{formatDate(value.from)} – {formatDate(value.to)}</span>}
    </div>
  );
}

// ---------------------------------------------------------------------------
export function ReasonDialog({ open, title, message, confirmLabel = 'Confirm', onClose, onConfirm }: {
  open: boolean; title: string; message: ReactNode; confirmLabel?: string; onClose: () => void; onConfirm: (reason: string) => Promise<void> | void;
}) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <Modal open={open} onClose={onClose} title={title} size="md"
      footer={<>
        <Button variant="outline" onClick={onClose}>Back</Button>
        <Button variant="danger" loading={busy} disabled={!reason.trim()} onClick={async () => {
          setBusy(true);
          try { await onConfirm(reason.trim()); setReason(''); } finally { setBusy(false); }
        }}>{confirmLabel}</Button>
      </>}>
      <div className="space-y-3 text-sm text-slate-600">
        <div>{message}</div>
        <Field label="Reason" required><Textarea value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why? (kept in history)" /></Field>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
export interface Col<T> { key: string; label: string; type?: 'text' | 'money' | 'number' | 'date' | 'weight'; render?: (r: T) => ReactNode; className?: string }

export function cellText(type: Col<unknown>['type'], v: unknown): ReactNode {
  if (v === null || v === undefined || v === '') return '—';
  if (type === 'money') return formatINR(v as number);
  if (type === 'date') return formatDate(String(v));
  if (type === 'number' || type === 'weight') return formatNumber(v as number);
  return String(v);
}

export function DataTable<T extends Record<string, any>>({ columns, rows, totals, onRow, empty, rowKey }: {
  columns: Col<T>[]; rows: T[]; totals?: Record<string, unknown>; onRow?: (r: T) => void; empty?: ReactNode; rowKey?: (r: T, i: number) => string;
}) {
  if (!rows.length) return <div className="p-8 text-center text-sm text-slate-500">{empty ?? 'No records'}</div>;
  const right = (c: Col<T>) => c.type === 'money' || c.type === 'number' || c.type === 'weight';
  return (
    <div className="overflow-x-auto">
      <table className="min-w-full divide-y divide-slate-100">
        <thead className="bg-slate-50">
          <tr>{columns.map((c) => <th key={c.key} className={clsx('th', right(c) && 'text-right', c.className)}>{c.label}</th>)}</tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {rows.map((r, i) => (
            <tr key={rowKey ? rowKey(r, i) : (r.id ?? i)} className={clsx(onRow && 'cursor-pointer hover:bg-navy-50/50')} onClick={onRow ? () => onRow(r) : undefined}>
              {columns.map((c) => (
                <td key={c.key} className={clsx('td whitespace-nowrap', right(c) && 'text-right tabular-nums', c.className)}>
                  {c.render ? c.render(r) : cellText(c.type, r[c.key])}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
        {totals && (
          <tfoot className="bg-slate-50 font-semibold">
            <tr>{columns.map((c, i) => (
              <td key={c.key} className={clsx('td whitespace-nowrap', right(c) && 'text-right tabular-nums')}>
                {i === 0 ? 'Total' : c.key in totals ? cellText(c.type, totals[c.key]) : ''}
              </td>
            ))}</tr>
          </tfoot>
        )}
      </table>
    </div>
  );
}

// ---------------------------------------------------------------------------
/** Open / Print / Download / WhatsApp for any generated document. */
export function DocActions({ build, fileName, whatsapp, compact }: {
  build: () => Promise<TDocumentDefinitions>; fileName: string; whatsapp?: { message: string; phone?: string | null }; compact?: boolean;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const run = (k: string, fn: (d: TDocumentDefinitions) => Promise<unknown>) => async () => {
    setBusy(k);
    try {
      const r = await fn(await build());
      if (k === 'wa') {
        if (r === 'opened-whatsapp') toast.info('PDF downloaded and WhatsApp opened with the message. Attach the downloaded PDF in WhatsApp and press send.', { duration: 8000 });
        else if (r === 'shared') toast.success('Share sheet opened. Choose WhatsApp and send it from there.');
      }
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(null); }
  };
  const size = compact ? 'sm' : 'md';
  return (
    <div className="flex flex-wrap gap-2">
      <Button size={size} variant="outline" loading={busy === 'open'} icon={<ExternalLink className="h-4 w-4" />} onClick={run('open', openPdf)}>View PDF</Button>
      <Button size={size} variant="outline" loading={busy === 'print'} icon={<Printer className="h-4 w-4" />} onClick={run('print', printPdf)}>Print</Button>
      <Button size={size} variant="outline" loading={busy === 'dl'} icon={<Download className="h-4 w-4" />} onClick={run('dl', (d) => downloadPdf(d, fileName))}>Download</Button>
      {whatsapp && (
        <Button size={size} variant="outline" loading={busy === 'wa'} className="text-emerald-700" icon={<MessageCircle className="h-4 w-4" />}
          onClick={run('wa', (d) => shareOnWhatsApp(d, fileName, whatsapp.message, whatsapp.phone))}>WhatsApp</Button>
      )}
    </div>
  );
}

export function KeyVal({ label, value, strong }: { label: string; value: ReactNode; strong?: boolean }) {
  return (
    <div className="flex justify-between gap-3 py-1 text-sm">
      <span className="text-slate-500">{label}</span>
      <span className={clsx('text-right', strong ? 'font-bold text-navy-900' : 'font-medium text-slate-800')}>{value ?? '—'}</span>
    </div>
  );
}

export const statusTone = (s: string): 'green' | 'amber' | 'red' | 'slate' | 'navy' =>
  s === 'final' || s === 'issued' || s === 'active' || s === 'completed' ? 'green' : s === 'draft' || s === 'planned' ? 'slate' : s === 'cancelled' ? 'red' : s === 'in_transit' ? 'navy' : 'amber';
