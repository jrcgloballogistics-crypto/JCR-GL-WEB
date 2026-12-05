import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ChevronLeft, ChevronRight, Eye, FileSpreadsheet, MoreVertical, Pencil, Plus, Power, Search, Trash2 } from 'lucide-react';
import clsx from 'clsx';
import { del, errorMessage, get, put } from '@/lib/api';
import { useAccess } from '@/lib/auth';
import { exportExcel } from '@/lib/excel';
import { todayIST } from '@/lib/format';
import { Badge, Button, Card, ConfirmDialog, Drawer, EmptyState, PageHeader, Select, Spinner } from '@/components/ui';
import { HistoryPanel } from '@/components/HistoryPanel';
import { DocumentsPanel } from '@/features/documents/DocumentsPanel';
import { MasterForm } from './MasterForm';
import type { MasterConfig } from './types';

const PAGE_SIZE = 25;

export function useDebounced<T>(value: T, ms = 300) {
  const [v, setV] = useState(value);
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return v;
}

export function MasterPage<T extends { id: string; is_active: boolean }>({ config }: { config: MasterConfig<T> }) {
  const { can } = useAccess();
  const canWrite = can(config.writePermission);
  const canDelete = can('records.delete');
  const qc = useQueryClient();

  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<'active' | 'inactive' | 'all'>('active');
  const [page, setPage] = useState(0);
  const [editing, setEditing] = useState<T | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [viewing, setViewing] = useState<T | null>(null);
  const [deleting, setDeleting] = useState<T | null>(null);
  const [busy, setBusy] = useState(false);
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const q = useDebounced(search);

  useEffect(() => setPage(0), [q, status]);

  // open a record directly: /parties?view=<id> (used by global search & links)
  const [sp, setSp] = useSearchParams();
  const viewId = sp.get('view');
  useEffect(() => {
    if (!viewId) return;
    get<T>(`/m/${config.resource}/${viewId}`).then(setViewing).catch((e) => toast.error(errorMessage(e)));
    setSp({}, { replace: true });
  }, [viewId]); // eslint-disable-line react-hooks/exhaustive-deps

  const { data, isLoading, isFetching, error } = useQuery({
    queryKey: [config.resource, 'list', q, status, page],
    placeholderData: keepPreviousData,
    queryFn: () => get<{ rows: T[]; count: number }>(`/m/${config.resource}`, { q, status, page, pageSize: PAGE_SIZE }),
  });

  const refresh = () => qc.invalidateQueries({ queryKey: [config.resource] });

  async function toggleActive(row: T) {
    setMenuFor(null);
    try {
      await put(`/m/${config.resource}/${row.id}`, { is_active: !row.is_active });
      toast.success(`${config.rowTitle(row)} marked ${row.is_active ? 'inactive' : 'active'}`);
      refresh();
    } catch (e) { toast.error(errorMessage(e)); }
  }

  async function doDelete() {
    if (!deleting) return;
    setBusy(true);
    try {
      await del(`/m/${config.resource}/${deleting.id}`);
      toast.success(`${config.rowTitle(deleting)} deleted`);
      setDeleting(null);
      refresh();
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
  }

  async function exportAll() {
    try {
      const all = await get<{ rows: Record<string, unknown>[] }>(`/m/${config.resource}`, { q, status, pageSize: 1000 });
      await exportExcel(`${config.title} ${todayIST()}`, [{ name: config.title, columns: config.exportColumns, rows: all.rows }]);
    } catch (e) { toast.error(errorMessage(e)); }
  }

  const rows = data?.rows ?? [];
  const count = data?.count ?? 0;
  const pages = Math.max(1, Math.ceil(count / PAGE_SIZE));
  const openNew = () => { setEditing(null); setFormOpen(true); };

  const actions = (row: T) => (
    <div className="relative flex justify-end gap-1">
      <Button size="sm" variant="ghost" title="View" onClick={() => setViewing(row)} icon={<Eye className="h-4 w-4" />} />
      {canWrite && <Button size="sm" variant="ghost" title="Edit" onClick={() => { setEditing(row); setFormOpen(true); }} icon={<Pencil className="h-4 w-4" />} />}
      {canWrite && <Button size="sm" variant="ghost" title="More" onClick={() => setMenuFor(menuFor === row.id ? null : row.id)} icon={<MoreVertical className="h-4 w-4" />} />}
      {menuFor === row.id && (
        <div className="absolute right-0 top-8 z-20 w-48 rounded-lg border border-slate-200 bg-white py-1 text-sm shadow-lg" onMouseLeave={() => setMenuFor(null)}>
          <button className="flex w-full items-center gap-2 px-3 py-2 hover:bg-slate-50" onClick={() => toggleActive(row)}>
            <Power className="h-4 w-4" /> Mark {row.is_active ? 'inactive' : 'active'}
          </button>
          {canDelete && (
            <button className="flex w-full items-center gap-2 px-3 py-2 text-red-600 hover:bg-red-50" onClick={() => { setMenuFor(null); setDeleting(row); }}>
              <Trash2 className="h-4 w-4" /> Delete permanently
            </button>
          )}
        </div>
      )}
    </div>
  );

  return (
    <div>
      <PageHeader
        title={config.title}
        subtitle={config.subtitle}
        actions={<>
          <Button variant="outline" icon={<FileSpreadsheet className="h-4 w-4" />} onClick={exportAll}>Export Excel</Button>
          {canWrite && <Button icon={<Plus className="h-4 w-4" />} onClick={openNew}>Add {config.singular}</Button>}
        </>}
      />

      <Card bodyClassName="p-0">
        <div className="flex flex-col gap-2 border-b border-slate-100 p-4 sm:flex-row sm:items-center">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input className="input pl-9" placeholder={config.searchPlaceholder} value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search" />
          </div>
          <div className="flex items-center gap-2">
            <Select value={status} onChange={(e) => setStatus(e.target.value as typeof status)} className="sm:w-36" aria-label="Status">
              <option value="active">Active</option>
              <option value="inactive">Inactive</option>
              <option value="all">All</option>
            </Select>
            {isFetching && <Spinner className="h-4 w-4" />}
          </div>
        </div>

        {error ? (
          <p className="p-6 text-sm text-red-600">{errorMessage(error)}</p>
        ) : isLoading ? (
          <div className="flex justify-center p-10"><Spinner /></div>
        ) : rows.length === 0 ? (
          <EmptyState
            icon={config.icon}
            title={q ? 'No matching records' : `No ${config.title.toLowerCase()} yet`}
            text={q ? 'Try a different search term.' : `Add your first ${config.singular.toLowerCase()}, or import them from Excel (Import / Export page).`}
            action={canWrite && !q && <Button icon={<Plus className="h-4 w-4" />} onClick={openNew}>Add {config.singular}</Button>}
          />
        ) : (
          <>
            <div className="hidden overflow-x-auto md:block">
              <table className="min-w-full divide-y divide-slate-100">
                <thead className="bg-slate-50">
                  <tr>
                    {config.columns.map((c) => <th key={c.key} className={clsx('th', c.className)}>{c.label}</th>)}
                    <th className="th w-32 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {rows.map((row) => (
                    <tr key={row.id} className={clsx('transition-colors hover:bg-slate-50/70', !row.is_active && 'opacity-60')}>
                      {config.columns.map((c) => (
                        <td key={c.key} className={clsx('td', c.key === 'name' || c.key === 'description' ? 'min-w-[12rem]' : 'whitespace-nowrap', c.className)}>
                          {c.render ? c.render(row) : String((row as Record<string, unknown>)[c.key] ?? '—')}
                        </td>
                      ))}
                      <td className="td">{actions(row)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <ul className="divide-y divide-slate-100 md:hidden">
              {rows.map((row) => (
                <li key={row.id} className={clsx('flex items-start gap-3 p-3', !row.is_active && 'opacity-60')}>
                  <button className="min-w-0 flex-1 text-left" onClick={() => setViewing(row)}>
                    <p className="truncate font-semibold text-navy-900">{config.rowTitle(row)}</p>
                    {config.rowSubtitle && <div className="mt-0.5 text-xs text-slate-500">{config.rowSubtitle(row)}</div>}
                    {!row.is_active && <Badge>Inactive</Badge>}
                  </button>
                  {actions(row)}
                </li>
              ))}
            </ul>

            <div className="flex items-center justify-between border-t border-slate-100 px-4 py-3 text-sm text-slate-600">
              <span>{count} record{count === 1 ? '' : 's'}</span>
              <div className="flex items-center gap-2">
                <Button size="sm" variant="outline" disabled={page === 0} onClick={() => setPage((p) => p - 1)} icon={<ChevronLeft className="h-4 w-4" />} aria-label="Previous page" />
                <span>Page {page + 1} of {pages}</span>
                <Button size="sm" variant="outline" disabled={page + 1 >= pages} onClick={() => setPage((p) => p + 1)} icon={<ChevronRight className="h-4 w-4" />} aria-label="Next page" />
              </div>
            </div>
          </>
        )}
      </Card>

      <MasterForm config={config} open={formOpen} row={editing} onClose={() => setFormOpen(false)}
        onSaved={(saved) => { refresh(); if (viewing?.id === saved.id) setViewing(saved); }} />

      <Drawer open={!!viewing} onClose={() => setViewing(null)} title={viewing ? config.rowTitle(viewing) : ''}>
        {viewing && (
          <div className="space-y-6">
            {config.detail?.(viewing, canWrite)}
            {config.documentLink && <DocumentsPanel link={{ [config.documentLink]: viewing.id }} />}
            <HistoryPanel table={config.historyTable} id={viewing.id} />
            {canWrite && (
              <div className="border-t border-slate-100 pt-4">
                <Button variant="outline" icon={<Pencil className="h-4 w-4" />} onClick={() => { setEditing(viewing); setFormOpen(true); }}>
                  Edit {config.singular}
                </Button>
              </div>
            )}
          </div>
        )}
      </Drawer>

      <ConfirmDialog
        open={!!deleting}
        title={`Delete ${config.singular.toLowerCase()}?`}
        danger
        loading={busy}
        confirmLabel="Delete permanently"
        onClose={() => setDeleting(null)}
        onConfirm={doDelete}
        message={<>
          <strong>{deleting && config.rowTitle(deleting)}</strong> will be removed permanently. Records already used in LRs, invoices or
          expenses cannot be deleted. Mark them inactive instead.<br /><br />
          Tip: download a backup first (Backup page) if you might need it again.
        </>}
      />
    </div>
  );
}
