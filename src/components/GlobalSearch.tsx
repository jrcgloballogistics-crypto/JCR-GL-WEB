import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Search } from 'lucide-react';
import { get } from '@/lib/api';
import { vehicleFmt } from '@/lib/format';
import { useDebounced } from '@/features/masters/MasterPage';
import { Spinner } from './ui';

type Hit = { id: string; title: string; subtitle?: string; status?: string };
const GROUPS: { key: string; label: string; to: (h: Hit) => string; fmt?: (s: string) => string }[] = [
  { key: 'lrs', label: 'LRs', to: (h) => `/lr/${h.id}` },
  { key: 'invoices', label: 'Invoices', to: (h) => `/billing/${h.id}` },
  { key: 'parties', label: 'Parties', to: (h) => `/parties?view=${h.id}` },
  { key: 'vehicles', label: 'Vehicles', to: (h) => `/vehicles?view=${h.id}`, fmt: vehicleFmt },
  { key: 'drivers', label: 'Drivers', to: (h) => `/drivers?view=${h.id}` },
  { key: 'payments', label: 'Payments', to: (h) => `/payments/${h.id}` },
  { key: 'materials', label: 'Materials', to: (h) => `/materials?view=${h.id}` },
  { key: 'stations', label: 'Stations', to: (h) => `/stations?view=${h.id}` },
  { key: 'vendors', label: 'Vendors', to: (h) => `/vendors?view=${h.id}` },
];

export function GlobalSearch() {
  const nav = useNavigate();
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const dq = useDebounced(q.trim(), 250);
  const ref = useRef<HTMLDivElement>(null);
  const { data, isFetching } = useQuery({ queryKey: ['search', dq], enabled: dq.length >= 2, queryFn: () => get<Record<string, Hit[]>>('/search', { q: dq }) });

  useEffect(() => {
    const h = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    const k = (e: KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); ref.current?.querySelector('input')?.focus(); } };
    document.addEventListener('mousedown', h);
    document.addEventListener('keydown', k);
    return () => { document.removeEventListener('mousedown', h); document.removeEventListener('keydown', k); };
  }, []);

  const groups = GROUPS.map((g) => ({ ...g, hits: data?.[g.key] ?? [] })).filter((g) => g.hits.length);
  const go = (to: string) => { setOpen(false); setQ(''); nav(to); };

  return (
    <div ref={ref} className="relative w-full max-w-xl">
      <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
      <input className="input h-9 border-slate-200 bg-slate-50 pl-9 hover:border-slate-300 focus:bg-white sm:pr-16" placeholder="Search LR, invoice, party, GSTIN, vehicle…" value={q}
        aria-label="Global search" onFocus={() => setOpen(true)} onChange={(e) => { setQ(e.target.value); setOpen(true); }}
        onKeyDown={(e) => { if (e.key === 'Escape') setOpen(false); if (e.key === 'Enter' && groups[0]) go(groups[0].to(groups[0].hits[0])); }} />
      <kbd className="pointer-events-none absolute right-2.5 top-1/2 hidden -translate-y-1/2 rounded border border-slate-200 bg-white px-1.5 font-sans text-[10.5px] font-medium text-slate-400 sm:block">Ctrl K</kbd>
      {open && dq.length >= 2 && (
        <div className="absolute z-40 mt-1.5 max-h-[70vh] w-full overflow-auto rounded-xl border border-slate-200 bg-white py-1.5 shadow-xl">
          {isFetching && !data && <div className="p-3"><Spinner className="h-4 w-4" /></div>}
          {data && !groups.length && <p className="px-3 py-2 text-sm text-slate-500">No results for “{dq}”</p>}
          {groups.map((g) => (
            <div key={g.key}>
              <p className="px-3 pt-2 text-[11px] font-semibold uppercase tracking-wide text-slate-400">{g.label}</p>
              {g.hits.map((h) => (
                <button key={h.id} className="block w-full px-3 py-1.5 text-left hover:bg-navy-50" onClick={() => go(g.to(h))}>
                  <span className="text-sm font-medium text-slate-800">{g.fmt ? g.fmt(h.title) : h.title}</span>
                  {h.status && h.status !== 'final' && h.status !== 'issued' && <span className="ml-2 text-xs text-amber-700">{h.status}</span>}
                  {h.subtitle && <span className="block truncate text-xs text-slate-500">{h.subtitle}</span>}
                </button>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
