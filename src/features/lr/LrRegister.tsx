import { useEffect, useState } from 'react';
import clsx from 'clsx';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ChevronLeft, ChevronRight, ClipboardList, FilePlus2, FileSpreadsheet, Printer, Search } from 'lucide-react';
import { errorMessage, get } from '@/lib/api';
import { exportExcel } from '@/lib/excel';
import { printPdf } from '@/lib/pdf';
import { formatDate, formatINR, todayIST, vehicleFmt, weight } from '@/lib/format';
import { Badge, Button, Card, EmptyState, Input, PageHeader, Select, Spinner } from '@/components/ui';
import { DateRange, presetRange, statusTone, type RangePreset } from '@/components/common';
import { PartyFilter } from '@/components/pickers';
import { useDebounced } from '@/features/masters/MasterPage';
import { buildBulkLrPdf } from './lrPdf';
import { PAYMENT_STATUSES } from './LrForm';

const PAGE = 50;

export function LrRegister() {
  const nav = useNavigate();
  const [params] = useSearchParams();
  const [range, setRange] = useState<{ from: string; to: string; preset: RangePreset }>({ ...presetRange('all'), preset: 'all' });
  const [q, setQ] = useState(params.get('q') ?? '');
  const [party, setParty] = useState({ id: '', name: '' });
  const [vehicle, setVehicle] = useState('');
  const [station, setStation] = useState('');
  const [material, setMaterial] = useState('');
  const [status, setStatus] = useState('');
  const [pay, setPay] = useState('');
  const [billed, setBilled] = useState(params.get('billed') ?? '');
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [printing, setPrinting] = useState(false);
  const filters = {
    q: useDebounced(q), from: range.from, to: range.to, party_id: party.id, vehicle: useDebounced(vehicle), station: useDebounced(station),
    material: useDebounced(material), status, payment_status: pay, billed,
  };
  useEffect(() => setPage(0), [JSON.stringify(filters)]); // eslint-disable-line react-hooks/exhaustive-deps

  const { data, isLoading, isFetching, error } = useQuery({
    queryKey: ['lrs', 'register', filters, page],
    placeholderData: keepPreviousData,
    queryFn: () => get<{ rows: any[]; count: number }>('/lrs', { ...filters, page, pageSize: PAGE }),
  });
  const rows = data?.rows ?? [];
  const pages = Math.max(1, Math.ceil((data?.count ?? 0) / PAGE));

  async function doExport() {
    try {
      const all = await get<{ rows: any[] }>('/lrs', { ...filters, pageSize: 5000 });
      await exportExcel(`LR register ${todayIST()}`, [{
        name: 'LR register',
        columns: [
          { key: 'lr_number', label: 'GR No.' }, { key: 'lr_date', label: 'Date', type: 'date' }, { key: 'status', label: 'Status' }, { key: 'vehicle_number', label: 'Vehicle' },
          { key: 'consignor_name', label: 'Consignor' }, { key: 'consignee_name', label: 'Consignee' }, { key: 'billing_party_name', label: 'Billing party' },
          { key: 'loading_station', label: 'From' }, { key: 'delivery_station', label: 'To' }, { key: 'material', label: 'Material' }, { key: 'packages', label: 'Pkgs', type: 'number' },
          { key: 'charged_weight', label: 'Charged weight', type: 'number' }, { key: 'charged_weight_unit', label: 'Unit' }, { key: 'eway_bill_no', label: 'E-way bill' },
          { key: 'freight_amount', label: 'Freight', type: 'money' }, { key: 'total_amount', label: 'Total', type: 'money' }, { key: 'advance_amount', label: 'Advance', type: 'money' },
          { key: 'balance_amount', label: 'Balance', type: 'money' }, { key: 'payment_status', label: 'Payment status' }, { key: 'invoice_number', label: 'Invoice' },
          { key: 'cancel_reason', label: 'Cancel reason' },
        ],
        rows: all.rows,
      }]);
    } catch (e) { toast.error(errorMessage(e)); }
  }

  async function bulkPrint() {
    if (!selected.size) return toast.error('Tick the LRs to print first');
    if (selected.size > 50) return toast.error('Print up to 50 LRs at a time');
    setPrinting(true);
    try { await printPdf(await buildBulkLrPdf([...selected])); } catch (e) { toast.error(errorMessage(e)); } finally { setPrinting(false); }
  }

  const toggle = (id: string) => setSelected((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  return (
    <div>
      <PageHeader title="LR Register" subtitle="All LRs: drafts, final and cancelled. Search, filter, print and export."
        actions={<>
          <Button variant="outline" icon={<Printer className="h-4 w-4" />} loading={printing} onClick={bulkPrint}>Print selected ({selected.size})</Button>
          <Button variant="outline" icon={<FileSpreadsheet className="h-4 w-4" />} onClick={doExport}>Export Excel</Button>
          <Button icon={<FilePlus2 className="h-4 w-4" />} onClick={() => nav('/lr/new')}>New LR</Button>
        </>} />

      <Card bodyClassName="p-0">
        <div className="space-y-3 border-b border-slate-100 p-4">
          <div className="flex flex-col gap-2 lg:flex-row">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input className="input pl-9" placeholder="Search GR no., party, vehicle, station, e-way bill, invoice, material…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search LRs" />
            </div>
            <DateRange value={range} onChange={setRange} />
          </div>
          <div className="grid grid-cols-2 gap-2 md:grid-cols-4 2xl:grid-cols-7">
            <PartyFilter label="" onChange={(id, name) => setParty({ id, name })} placeholder="Any party" />
            <Input placeholder="Vehicle" value={vehicle} onChange={(e) => setVehicle(e.target.value)} />
            <Input placeholder="Station (from/to)" value={station} onChange={(e) => setStation(e.target.value)} />
            <Input placeholder="Material" value={material} onChange={(e) => setMaterial(e.target.value)} />
            <Select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status"><option value="">All statuses</option><option value="draft">Draft</option><option value="final">Final</option><option value="cancelled">Cancelled</option></Select>
            <Select value={pay} onChange={(e) => setPay(e.target.value)} aria-label="Payment status"><option value="">Any payment status</option>{PAYMENT_STATUSES.map((p) => <option key={p}>{p}</option>)}</Select>
            <Select value={billed} onChange={(e) => setBilled(e.target.value)} aria-label="Billed"><option value="">Billed & unbilled</option><option value="no">Not billed</option><option value="yes">Billed</option></Select>
          </div>
        </div>

        {error ? <p className="p-6 text-sm text-red-600">{errorMessage(error)}</p>
          : isLoading ? <div className="flex justify-center p-10"><Spinner /></div>
          : !rows.length ? <EmptyState icon={<ClipboardList className="h-6 w-6" />} title="No LRs found" text="Change the filters or create a new LR." action={<Button onClick={() => nav('/lr/new')}>New LR</Button>} />
          : (
            <>
              <div className="hidden overflow-x-auto md:block">
                <table className="min-w-full divide-y divide-slate-100">
                  <thead className="bg-slate-50"><tr>
                    <th className="th w-8"><input type="checkbox" aria-label="Select all" checked={rows.every((r) => selected.has(r.id))} onChange={(e) => setSelected((s) => { const n = new Set(s); rows.forEach((r) => (e.target.checked ? n.add(r.id) : n.delete(r.id))); return n; })} /></th>
                    {['GR No.', 'Date', 'Vehicle', 'Consignor → Consignee', 'Route', 'Material', 'Charged wt', 'E-way bill', 'Amount', 'Status'].map((h) => (
                      <th key={h} className={clsx('th', (h === 'Amount' || h === 'Charged wt') && 'text-right', (h === 'Material' || h === 'E-way bill') && 'hidden 2xl:table-cell')}>
                        {h === 'Route' ? <>Route<span className="2xl:hidden"> / material</span></> : h}
                      </th>
                    ))}
                  </tr></thead>
                  <tbody className="divide-y divide-slate-100">
                    {rows.map((l) => (
                      <tr key={l.id} className="hover:bg-navy-50/40">
                        <td className="td"><input type="checkbox" aria-label={`Select ${l.lr_number}`} checked={selected.has(l.id)} onChange={() => toggle(l.id)} /></td>
                        <td className="td font-semibold"><Link className="text-navy-700 hover:underline" to={`/lr/${l.id}`}>{l.lr_number}</Link></td>
                        <td className="td whitespace-nowrap">{formatDate(l.lr_date)}</td>
                        <td className="td whitespace-nowrap font-medium text-slate-800">{vehicleFmt(l.vehicle_number) || '—'}</td>
                        <td className="td"><div className="max-w-[13rem] truncate font-medium text-slate-800" title={l.consignor_name ?? ''}>{l.consignor_name ?? '—'}</div><div className="max-w-[13rem] truncate text-xs text-slate-500" title={l.consignee_name ?? ''}>→ {l.consignee_name ?? '—'}</div></td>
                        <td className="td"><div className="max-w-[12rem] truncate text-xs text-slate-700" title={`${l.loading_station ?? ''} → ${l.delivery_station ?? ''}`}>{l.loading_station ?? '—'} <span className="text-slate-400">→</span> {l.delivery_station ?? '—'}</div><div className="max-w-[12rem] truncate text-xs text-slate-500 2xl:hidden">{l.material ?? ''}</div></td>
                        <td className="td hidden 2xl:table-cell"><div className="max-w-[12rem] truncate text-xs">{l.material ?? '—'}</div></td>
                        <td className="td whitespace-nowrap text-right tabular-nums">{weight(l.charged_weight, l.charged_weight_unit) || '—'}</td>
                        <td className="td hidden whitespace-nowrap text-xs 2xl:table-cell">{l.eway_bill_no ?? '—'}</td>
                        <td className="td whitespace-nowrap text-right font-medium tabular-nums text-slate-900">{l.total_amount ? formatINR(l.total_amount) : <span className="text-xs text-slate-500">{l.payment_status}</span>}</td>
                        <td className="td">
                          <div className="flex flex-wrap items-start gap-1">
                            <Badge tone={statusTone(l.status)}>{l.status}</Badge>
                            {l.invoice_number ? <Badge tone="navy">Inv {l.invoice_number}</Badge> : l.status === 'final' && <Badge tone="amber">Unbilled</Badge>}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <ul className="divide-y divide-slate-100 md:hidden">
                {rows.map((l) => (
                  <li key={l.id} className="flex gap-3 p-3">
                    <input type="checkbox" className="mt-1" checked={selected.has(l.id)} onChange={() => toggle(l.id)} aria-label={`Select ${l.lr_number}`} />
                    <Link to={`/lr/${l.id}`} className="min-w-0 flex-1">
                      <div className="flex items-center justify-between"><span className="font-semibold text-navy-900">GR {l.lr_number}</span><Badge tone={statusTone(l.status)}>{l.status}</Badge></div>
                      <div className="text-xs text-slate-500">{formatDate(l.lr_date)} · {vehicleFmt(l.vehicle_number)} · {l.loading_station} → {l.delivery_station}</div>
                      <div className="truncate text-xs">{l.consignor_name} → {l.consignee_name}</div>
                    </Link>
                  </li>
                ))}
              </ul>
              <div className="flex items-center justify-between border-t border-slate-100 px-4 py-3 text-sm text-slate-600">
                <span>{data?.count} LR(s) {isFetching && <Spinner className="ml-2 inline h-4 w-4" />}</span>
                <div className="flex items-center gap-2">
                  <Button size="sm" variant="outline" disabled={page === 0} onClick={() => setPage((p) => p - 1)} icon={<ChevronLeft className="h-4 w-4" />} aria-label="Previous page" />
                  <span>Page {page + 1} of {pages}</span>
                  <Button size="sm" variant="outline" disabled={page + 1 >= pages} onClick={() => setPage((p) => p + 1)} icon={<ChevronRight className="h-4 w-4" />} aria-label="Next page" />
                </div>
              </div>
            </>
          )}
      </Card>
    </div>
  );
}
