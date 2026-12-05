import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronDown, ChevronRight, History } from 'lucide-react';
import { get } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { Spinner } from './ui';

const IGNORE = new Set(['updated_at', 'updated_by', 'created_at', 'created_by', 'company_snapshot', 'data']);
const label = (k: string) => k.replace(/_/g, ' ');
const show = (v: unknown) => (v === null || v === undefined || v === '' ? '—' : typeof v === 'object' ? JSON.stringify(v) : String(v));

/** Change history from the audit log (who/what/when, old → new values). */
export function HistoryPanel({ table, id }: { table: string; id: string }) {
  const [open, setOpen] = useState(false);
  const { data, isLoading } = useQuery({
    queryKey: ['history', table, id],
    queryFn: () => get<{ id: number; action: string; changed_fields: string[] | null; changed_at: string; old_data: any; new_data: any }[]>(`/history/${table}/${id}`),
    enabled: open,
  });
  return (
    <section className="rounded-lg border border-slate-200">
      <button className="flex w-full items-center gap-2 px-3 py-2 text-sm font-semibold text-navy-900" onClick={() => setOpen((v) => !v)}>
        {open ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
        <History className="h-4 w-4" /> Change history
      </button>
      {open && (
        <div className="border-t border-slate-100 p-3">
          {isLoading ? <Spinner /> : !data?.length ? <p className="text-sm text-slate-500">No changes recorded.</p> : (
            <ol className="space-y-3">
              {data.map((h) => {
                const fields = (h.changed_fields ?? []).filter((f) => !IGNORE.has(f));
                return (
                  <li key={h.id} className="text-xs">
                    <div className="font-medium text-slate-800">
                      {h.action === 'INSERT' ? 'Created' : h.action === 'DELETE' ? 'Deleted' : 'Changed'} · <span className="text-slate-500">{formatDateTime(h.changed_at)}</span>
                    </div>
                    {h.action === 'UPDATE' && fields.length > 0 && (
                      <ul className="mt-1 space-y-0.5 text-slate-600">
                        {fields.slice(0, 12).map((f) => (
                          <li key={f}><span className="font-medium">{label(f)}</span>: <span className="text-red-700 line-through">{show(h.old_data?.[f])}</span> → <span className="text-emerald-700">{show(h.new_data?.[f])}</span></li>
                        ))}
                      </ul>
                    )}
                  </li>
                );
              })}
            </ol>
          )}
        </div>
      )}
    </section>
  );
}
