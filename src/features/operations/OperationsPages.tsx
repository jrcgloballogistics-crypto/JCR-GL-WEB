import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Ban, FileSpreadsheet, Pencil, Plus, Route, Search, Trash2, Wallet } from 'lucide-react';
import { del, errorMessage, get, post, put, uploadFile } from '@/lib/api';
import { exportExcel } from '@/lib/excel';
import { formatDate, formatINR, todayIST, vehicleFmt } from '@/lib/format';
import { num, round2 } from '@shared/money';
import type { Driver, Vehicle, Vendor } from '@/lib/types';
import { Badge, Button, Card, ConfirmDialog, EmptyState, Field, Input, Modal, PageHeader, Select, Spinner, Textarea } from '@/components/ui';
import { Combobox } from '@/components/Combobox';
import { CategorySelect, DriverPicker, StationInput, VendorPicker } from '@/components/pickers';
import { DataTable, DateRange, KeyVal, ReasonDialog, presetRange, statusTone, type RangePreset } from '@/components/common';
import { HistoryPanel } from '@/components/HistoryPanel';
import { DocumentsPanel } from '@/features/documents/DocumentsPanel';
import { useDebounced } from '@/features/masters/MasterPage';
import { MODES } from '@/features/payments/PaymentPages';

const TRIP_STATUS = [['planned', 'Planned'], ['in_transit', 'In transit'], ['completed', 'Completed'], ['cancelled', 'Cancelled']] as const;

function VehiclePick({ label, onPick, disabled }: { label: string; onPick: (v: Vehicle | null) => void; disabled?: boolean }) {
  const [t, setT] = useState(label);
  useEffect(() => setT(label), [label]);
  return (
    <Combobox<Vehicle> value={t} disabled={disabled} placeholder="Search vehicle"
      onTextChange={(x) => { setT(x); if (!x) onPick(null); }}
      onSelect={(o) => { if (o) { setT(formatVehicle(o.data)); onPick(o.data); } }}
      search={async (q) => (await get<{ rows: Vehicle[] }>('/m/vehicles', { q, pageSize: 15 })).rows.map((v) => ({ id: v.id, label: formatVehicle(v), sublabel: v.vehicle_type ?? undefined, data: v }))} />
  );
}
const formatVehicle = (v: Pick<Vehicle, 'vehicle_number'>) => vehicleFmt(v.vehicle_number);

// ======================================================================
// TRIPS
// ======================================================================
export function TripList() {
  const nav = useNavigate();
  const [range, setRange] = useState<{ from: string; to: string; preset: RangePreset }>({ ...presetRange('fy'), preset: 'fy' });
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [editing, setEditing] = useState<any | null>(null);
  const f = { q: useDebounced(q), from: range.from, to: range.to, status };
  const { data, isLoading } = useQuery({ queryKey: ['trips', f], placeholderData: keepPreviousData, queryFn: () => get<any[]>('/trips', f) });
  const rows = data ?? [];
  return (
    <div>
      <PageHeader title="Vehicle trips" subtitle="Link LRs and expenses to a trip to see its profit."
        actions={<Button icon={<Plus className="h-4 w-4" />} onClick={() => setEditing({})}>New trip</Button>} />
      <Card bodyClassName="p-0">
        <div className="flex flex-col gap-2 border-b border-slate-100 p-4 lg:flex-row lg:items-center">
          <div className="relative flex-1"><Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input className="input pl-9" placeholder="Trip no., vehicle, route, driver…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search trips" /></div>
          <Select className="lg:w-40" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status"><option value="">All statuses</option>{TRIP_STATUS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select>
          <DateRange value={range} onChange={setRange} />
        </div>
        {isLoading ? <div className="p-8"><Spinner /></div> : !rows.length ? <EmptyState icon={<Route className="h-6 w-6" />} title="No trips" text="Create a trip for a vehicle, then link its LRs and expenses." /> : (
          <DataTable onRow={(r) => nav(`/trips/${r.id}`)} columns={[
            { key: 'trip_number', label: 'Trip', render: (r: any) => <span className="font-semibold text-navy-700">{r.trip_number}</span> },
            { key: 'start_date', label: 'Start', type: 'date' }, { key: 'vehicle_number', label: 'Vehicle', render: (r: any) => vehicleFmt(r.vehicle_number) },
            { key: 'driver_name', label: 'Driver' }, { key: 'route', label: 'Route', render: (r: any) => `${r.from_station ?? ''} → ${r.to_station ?? ''}` },
            { key: 'lr_count', label: 'LRs', type: 'number' }, { key: 'revenue', label: 'LR freight', type: 'money' }, { key: 'expenses', label: 'Expenses', type: 'money' },
            { key: 'profit', label: 'Profit', render: (r: any) => <span className={Number(r.profit) < 0 ? 'text-red-600' : 'text-emerald-700'}>{formatINR(r.profit)}</span>, className: 'text-right' },
            { key: 'status', label: 'Status', render: (r: any) => <Badge tone={statusTone(r.status)}>{r.status.replace('_', ' ')}</Badge> },
          ]} rows={rows} totals={{ revenue: rows.reduce((s, r) => s + Number(r.revenue), 0), expenses: rows.reduce((s, r) => s + Number(r.expenses), 0), lr_count: rows.reduce((s, r) => s + Number(r.lr_count), 0) }} />
        )}
      </Card>
      <TripForm trip={editing} onClose={() => setEditing(null)} onSaved={(t) => nav(`/trips/${t.id}`)} />
    </div>
  );
}

function TripForm({ trip, onClose, onSaved }: { trip: any | null; onClose: () => void; onSaved: (t: any) => void }) {
  const [f, setF] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!trip) return;
    setF({ trip_number: trip.trip_number ?? '', vehicle_id: trip.vehicle_id ?? '', vehicle_number: trip.vehicle_number ?? '', driver_id: trip.driver_id ?? '', driver_name: trip.driver_name ?? '',
      start_date: trip.start_date ?? todayIST(), end_date: trip.end_date ?? '', from_station: trip.from_station ?? '', to_station: trip.to_station ?? '',
      start_km: trip.start_km ?? '', end_km: trip.end_km ?? '', status: trip.status ?? 'planned', notes: trip.notes ?? '' });
  }, [trip]);
  async function save() {
    if (!f.vehicle_id && !f.vehicle_number) return toast.error('Select the vehicle');
    setBusy(true);
    try {
      const body = { ...f, start_km: f.start_km === '' ? null : Number(f.start_km), end_km: f.end_km === '' ? null : Number(f.end_km) };
      const t = trip?.id ? await put(`/trips/${trip.id}`, body) : await post('/trips', body);
      toast.success(`Trip ${t.trip_number} saved`); onSaved(t); onClose();
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
  }
  return (
    <Modal open={!!trip} onClose={onClose} title={trip?.id ? `Edit trip ${trip.trip_number}` : 'New trip'} size="lg"
      footer={<><Button variant="outline" onClick={onClose}>Cancel</Button><Button loading={busy} onClick={save}>Save trip</Button></>}>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label="Vehicle" required><VehiclePick label={vehicleFmt(f.vehicle_number)} onPick={(v) => setF({ ...f, vehicle_id: v?.id ?? '', vehicle_number: v?.vehicle_number ?? '' })} /></Field>
        <Field label="Driver"><DriverPicker value={f.driver_name ?? ''} onChange={(d: Driver | null, t) => setF({ ...f, driver_name: t, driver_id: d?.id ?? '' })} /></Field>
        <Field label="Trip number" hint="Blank = automatic"><Input value={f.trip_number ?? ''} onChange={(e) => setF({ ...f, trip_number: e.target.value })} /></Field>
        <Field label="Status"><Select value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}>{TRIP_STATUS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select></Field>
        <Field label="From"><StationInput value={f.from_station ?? ''} onChange={(_s, t) => setF((x) => ({ ...x, from_station: t }))} /></Field>
        <Field label="To"><StationInput value={f.to_station ?? ''} onChange={(_s, t) => setF((x) => ({ ...x, to_station: t }))} /></Field>
        <Field label="Start date"><Input type="date" value={f.start_date ?? ''} onChange={(e) => setF({ ...f, start_date: e.target.value })} /></Field>
        <Field label="End date"><Input type="date" value={f.end_date ?? ''} onChange={(e) => setF({ ...f, end_date: e.target.value })} /></Field>
        <Field label="Start KM"><Input inputMode="decimal" value={f.start_km ?? ''} onChange={(e) => setF({ ...f, start_km: e.target.value })} /></Field>
        <Field label="End KM"><Input inputMode="decimal" value={f.end_km ?? ''} onChange={(e) => setF({ ...f, end_km: e.target.value })} /></Field>
        <Field label="Notes" className="sm:col-span-2"><Textarea value={f.notes ?? ''} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
      </div>
    </Modal>
  );
}

export function TripView() {
  const { id } = useParams();
  const nav = useNavigate();
  const qc = useQueryClient();
  const { data: t, isLoading } = useQuery({ queryKey: ['trip', id], queryFn: () => get<any>(`/trips/${id}`) });
  const [editing, setEditing] = useState<any | null>(null);
  const [linking, setLinking] = useState(false);
  const [expense, setExpense] = useState<any | null>(null);
  const [deleting, setDeleting] = useState(false);
  const candidates = useQuery({ queryKey: ['lrs', 'for-trip', t?.vehicle_number], enabled: linking && !!t, queryFn: () => get<{ rows: any[] }>('/lrs', { vehicle: t.vehicle_number, pageSize: 200 }) });
  const [picked, setPicked] = useState<Set<string>>(new Set());
  useEffect(() => { if (t) setPicked(new Set(t.lrs.map((l: any) => l.id))); }, [t, linking]);
  const refresh = () => { qc.invalidateQueries({ queryKey: ['trip', id] }); qc.invalidateQueries({ queryKey: ['trips'] }); };
  if (isLoading || !t) return <div className="p-10"><Spinner /></div>;

  async function saveLinks() {
    try {
      await put(`/trips/${t.id}`, { ...t, lr_ids: [...picked], start_km: t.start_km === null ? null : Number(t.start_km), end_km: t.end_km === null ? null : Number(t.end_km) });
      toast.success('LRs linked'); setLinking(false); refresh();
    } catch (e) { toast.error(errorMessage(e)); }
  }

  return (
    <div className="space-y-5">
      <PageHeader title={`Trip ${t.trip_number}`} subtitle={`${vehicleFmt(t.vehicle_number)} · ${t.from_station ?? ''} → ${t.to_station ?? ''}`}
        actions={<>
          <Badge tone={statusTone(t.status)}>{t.status.replace('_', ' ')}</Badge>
          <Button variant="outline" icon={<Pencil className="h-4 w-4" />} onClick={() => setEditing(t)}>Edit</Button>
          <Button variant="ghost" className="text-red-600" icon={<Trash2 className="h-4 w-4" />} onClick={() => setDeleting(true)}>Delete</Button>
        </>} />
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        <Card title="Trip"><KeyVal label="Driver" value={t.driver_name ?? '—'} /><KeyVal label="Dates" value={`${formatDate(t.start_date)} – ${formatDate(t.end_date)}`} />
          <KeyVal label="KM" value={t.start_km && t.end_km ? `${Number(t.end_km) - Number(t.start_km)} km` : '—'} /><KeyVal label="Notes" value={t.notes ?? '—'} /></Card>
        <Card title="Profit (booked)"><KeyVal label={`LR freight (${t.lr_count} LRs)`} value={formatINR(t.revenue)} /><KeyVal label="Trip expenses" value={formatINR(t.expenses)} />
          <KeyVal label="Profit" value={<span className={Number(t.profit) < 0 ? 'text-red-600' : 'text-emerald-700'}>{formatINR(t.profit)}</span>} strong /></Card>
        <Card title="Actions"><div className="flex flex-col gap-2">
          <Button variant="secondary" onClick={() => setLinking(true)}>Link / unlink LRs</Button>
          <Button variant="secondary" onClick={() => setExpense({ trip_id: t.id, vehicle_id: t.vehicle_id, vehicle_label: vehicleFmt(t.vehicle_number), trip_label: t.trip_number })}>Add trip expense</Button>
        </div></Card>
      </div>
      <Card title="LRs on this trip" bodyClassName="p-0">
        <DataTable empty="No LRs linked" onRow={(r) => nav(`/lr/${r.id}`)} columns={[
          { key: 'lr_number', label: 'GR No.' }, { key: 'lr_date', label: 'Date', type: 'date' }, { key: 'consignor_name', label: 'Consignor' }, { key: 'consignee_name', label: 'Consignee' },
          { key: 'route', label: 'Route', render: (r: any) => `${r.loading_station ?? ''} → ${r.delivery_station ?? ''}` }, { key: 'total_amount', label: 'Freight', type: 'money' },
          { key: 'status', label: 'Status', render: (r: any) => <Badge tone={statusTone(r.status)}>{r.status}</Badge> },
        ]} rows={t.lrs} />
      </Card>
      <Card title="Trip expenses" bodyClassName="p-0">
        <DataTable empty="No expenses" onRow={(r) => setExpense(r)} columns={[
          { key: 'expense_date', label: 'Date', type: 'date' }, { key: 'category', label: 'Category' }, { key: 'vendor_name', label: 'Vendor' }, { key: 'notes', label: 'Description' },
          { key: 'payment_type', label: 'Paid', render: (r: any) => (r.payment_type === 'credit' ? <Badge tone="amber">Credit</Badge> : r.payment_mode) }, { key: 'amount', label: 'Amount', type: 'money' },
        ]} rows={t.expense_items} totals={{ amount: t.expenses }} />
      </Card>
      <Card><DocumentsPanel link={{ trip_id: t.id }} /></Card>
      <HistoryPanel table="trips" id={t.id} />

      <TripForm trip={editing} onClose={() => setEditing(null)} onSaved={refresh} />
      <ExpenseForm expense={expense} onClose={() => setExpense(null)} onSaved={refresh} />
      <Modal open={linking} onClose={() => setLinking(false)} title={`LRs of ${vehicleFmt(t.vehicle_number)}`} size="xl"
        footer={<><Button variant="outline" onClick={() => setLinking(false)}>Cancel</Button><Button onClick={saveLinks}>Save ({picked.size} linked)</Button></>}>
        {candidates.isLoading ? <Spinner /> : (
          <ul className="divide-y divide-slate-100 text-sm">
            {(candidates.data?.rows ?? []).filter((l) => l.status !== 'cancelled' && (!l.trip_id || l.trip_id === t.id)).map((l) => (
              <li key={l.id}><label className="flex items-center gap-3 py-2">
                <input type="checkbox" checked={picked.has(l.id)} onChange={() => setPicked((s) => { const n = new Set(s); if (n.has(l.id)) n.delete(l.id); else n.add(l.id); return n; })} />
                <span className="font-semibold">GR {l.lr_number}</span><span className="text-slate-500">{formatDate(l.lr_date)} · {l.loading_station} → {l.delivery_station} · {l.consignee_name}</span>
              </label></li>
            ))}
            {!candidates.data?.rows.length && <li className="py-3 text-slate-500">No LRs found for this vehicle.</li>}
          </ul>
        )}
      </Modal>
      <ConfirmDialog open={deleting} danger title="Delete trip?" confirmLabel="Delete" onClose={() => setDeleting(false)}
        message="Only trips without linked LRs or expenses can be deleted. Otherwise mark the trip cancelled."
        onConfirm={async () => { try { await del(`/trips/${t.id}`); toast.success('Trip deleted'); nav('/trips'); } catch (e) { toast.error(errorMessage(e)); setDeleting(false); } }} />
    </div>
  );
}

// ======================================================================
// EXPENSES
// ======================================================================
export function ExpenseForm({ expense, onClose, onSaved }: { expense: any | null; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState<Record<string, string>>({});
  const [labels, setLabels] = useState({ vehicle: '', vendor: '', trip: '' });
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<Record<string, boolean>>({});
  useEffect(() => {
    if (!expense) return;
    setF({ expense_date: expense.expense_date ?? todayIST(), category_id: expense.category_id ?? '', amount: expense.amount ? String(Number(expense.amount)) : '',
      payment_type: expense.payment_type ?? 'paid', payment_mode: expense.payment_mode ?? 'Cash', vehicle_id: expense.vehicle_id ?? '', trip_id: expense.trip_id ?? '',
      lr_id: expense.lr_id ?? '', vendor_id: expense.vendor_id ?? '', bill_no: expense.bill_no ?? '', reference_no: expense.reference_no ?? '', due_date: expense.due_date ?? '', notes: expense.notes ?? '' });
    setLabels({ vehicle: expense.vehicle_label ?? vehicleFmt(expense.vehicle_number), vendor: expense.vendor_name ?? '', trip: expense.trip_label ?? expense.trip_number ?? '' });
    setFile(null); setErr({});
  }, [expense]);
  const paidPart = Number(expense?.paid_amount ?? 0) > 0;

  async function save() {
    const e: Record<string, boolean> = {};
    if (!f.category_id) e.category_id = true;
    if (!(num(f.amount) > 0)) e.amount = true;
    if (f.payment_type === 'credit' && !f.vendor_id) e.vendor_id = true;
    setErr(e);
    if (Object.keys(e).length) return toast.error(e.vendor_id ? 'A bill on credit needs a vendor' : 'Fill category and amount');
    setBusy(true);
    try {
      const body = { ...f, amount: num(f.amount) };
      const saved = expense?.id ? await put(`/expenses/${expense.id}`, body) : await post('/expenses', body);
      if (file) {
        const up = await uploadFile(file);
        await post('/documents', { file_id: up.id, category: f.payment_type === 'credit' ? 'Vendor bill' : 'Other', title: `${saved.category_name} ${f.bill_no || ''}`.trim(), doc_number: f.bill_no, doc_date: f.expense_date,
          expense_id: saved.id, vendor_id: f.vendor_id || undefined, vehicle_id: f.vehicle_id || undefined, trip_id: f.trip_id || undefined });
      }
      toast.success('Expense saved'); onSaved(); onClose();
    } catch (x) { toast.error(errorMessage(x)); } finally { setBusy(false); }
  }

  return (
    <Modal open={!!expense} onClose={onClose} title={expense?.id ? 'Edit expense' : 'Add expense'} size="lg"
      footer={<><Button variant="outline" onClick={onClose}>Cancel</Button><Button loading={busy} onClick={save}>Save expense</Button></>}>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label="Date" required><Input type="date" value={f.expense_date ?? ''} onChange={(e) => setF({ ...f, expense_date: e.target.value })} /></Field>
        <Field label="Category" required><CategorySelect value={f.category_id ?? ''} invalid={err.category_id} onChange={(v) => setF({ ...f, category_id: v })} /></Field>
        <Field label="Amount ₹" required><Input inputMode="decimal" invalid={err.amount} value={f.amount ?? ''} onChange={(e) => setF({ ...f, amount: e.target.value })} /></Field>
        <Field label="How was it paid?">
          <Select value={f.payment_type} disabled={paidPart} onChange={(e) => setF({ ...f, payment_type: e.target.value })}>
            <option value="paid">Paid now (cash / bank / UPI)</option><option value="credit">On credit: vendor bill to pay later</option>
          </Select>
        </Field>
        {f.payment_type === 'paid' && <Field label="Payment mode"><Select value={f.payment_mode} onChange={(e) => setF({ ...f, payment_mode: e.target.value })}>{MODES.map((m) => <option key={m}>{m}</option>)}</Select></Field>}
        <Field label={f.payment_type === 'credit' ? 'Vendor' : 'Vendor (optional)'} required={f.payment_type === 'credit'}>
          <VendorPicker value={labels.vendor} invalid={err.vendor_id} onChange={(v: Vendor | null, t) => { setLabels((l) => ({ ...l, vendor: t })); setF((x) => ({ ...x, vendor_id: v?.id ?? '' })); }} />
        </Field>
        <Field label="Vehicle (optional)"><VehiclePick label={labels.vehicle} onPick={(v) => setF((x) => ({ ...x, vehicle_id: v?.id ?? '' }))} /></Field>
        <Field label="Trip (optional)">
          <Combobox value={labels.trip} placeholder="Search trip no."
            onTextChange={(t) => { setLabels((l) => ({ ...l, trip: t })); if (!t) setF((x) => ({ ...x, trip_id: '' })); }}
            onSelect={(o) => { if (o) { setLabels((l) => ({ ...l, trip: o.label })); setF((x) => ({ ...x, trip_id: o.id })); } }}
            search={async (q) => (await get<any[]>('/trips', { q })).slice(0, 15).map((t) => ({ id: t.id, label: t.trip_number, sublabel: `${vehicleFmt(t.vehicle_number)} · ${t.from_station ?? ''} → ${t.to_station ?? ''}`, data: t }))} />
        </Field>
        <Field label="Bill / voucher no."><Input value={f.bill_no ?? ''} onChange={(e) => setF({ ...f, bill_no: e.target.value })} /></Field>
        {f.payment_type === 'credit' ? <Field label="Pay by (due date)"><Input type="date" value={f.due_date ?? ''} onChange={(e) => setF({ ...f, due_date: e.target.value })} /></Field>
          : <Field label="Payment reference"><Input value={f.reference_no ?? ''} onChange={(e) => setF({ ...f, reference_no: e.target.value })} /></Field>}
        <Field label="Description" className="sm:col-span-2"><Textarea value={f.notes ?? ''} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
        <Field label="Attach bill / receipt (optional)" className="sm:col-span-2" hint="PDF or photo"><input type="file" className="input" accept="application/pdf,image/png,image/jpeg,image/webp" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></Field>
        {paidPart && <p className="text-xs text-amber-700 sm:col-span-2">₹{Number(expense.paid_amount)} has already been paid against this bill, so the vendor and payment type are locked.</p>}
      </div>
    </Modal>
  );
}

export function ExpenseList() {
  const qc = useQueryClient();
  const [range, setRange] = useState<{ from: string; to: string; preset: RangePreset }>({ ...presetRange('this_month'), preset: 'this_month' });
  const [q, setQ] = useState('');
  const [cat, setCat] = useState('');
  const [type, setType] = useState('');
  const [editing, setEditing] = useState<any | null>(null);
  const [deleting, setDeleting] = useState<any | null>(null);
  const f = { q: useDebounced(q), from: range.from, to: range.to, category_id: cat, payment_type: type };
  const { data, isLoading } = useQuery({ queryKey: ['expenses', f], placeholderData: keepPreviousData, queryFn: () => get<any[]>('/expenses', f) });
  const rows = useMemo(() => data ?? [], [data]);
  const refresh = () => { qc.invalidateQueries({ queryKey: ['expenses'] }); qc.invalidateQueries({ queryKey: ['dashboard'] }); };
  const byCat = useMemo(() => Object.entries(rows.reduce<Record<string, number>>((m, r) => { m[r.category_name ?? r.category] = (m[r.category_name ?? r.category] ?? 0) + Number(r.amount); return m; }, {})).sort((a, b) => b[1] - a[1]), [rows]);
  const cols = [
    { key: 'expense_date', label: 'Date', type: 'date' as const }, { key: 'category_name', label: 'Category' },
    { key: 'vehicle_number', label: 'Vehicle', render: (r: any) => vehicleFmt(r.vehicle_number) || '—' }, { key: 'trip_number', label: 'Trip' },
    { key: 'vendor_name', label: 'Vendor' }, { key: 'bill_no', label: 'Bill no.' }, { key: 'notes', label: 'Description' },
    { key: 'payment_type', label: 'Paid', render: (r: any) => (r.payment_type === 'credit' ? <Badge tone={Number(r.paid_amount) >= Number(r.amount) ? 'green' : 'amber'}>{Number(r.paid_amount) >= Number(r.amount) ? 'Credit · settled' : 'Credit · due'}</Badge> : r.payment_mode) },
    { key: 'amount', label: 'Amount', type: 'money' as const },
    { key: 'act', label: '', render: (r: any) => <Button size="sm" variant="ghost" aria-label="Delete" icon={<Trash2 className="h-4 w-4 text-red-500" />} onClick={(e) => { e.stopPropagation(); setDeleting(r); }} /> },
  ];
  return (
    <div>
      <PageHeader title="Expenses" subtitle="Every cost is recorded once here: paid on the spot, or on credit as a vendor bill."
        actions={<>
          <Button variant="outline" icon={<FileSpreadsheet className="h-4 w-4" />} onClick={() => exportExcel(`Expenses ${todayIST()}`, [{ name: 'Expenses', columns: [
            { key: 'expense_date', label: 'Date', type: 'date' }, { key: 'category_name', label: 'Category' }, { key: 'vehicle_number', label: 'Vehicle' }, { key: 'trip_number', label: 'Trip' },
            { key: 'vendor_name', label: 'Vendor' }, { key: 'bill_no', label: 'Bill no.' }, { key: 'payment_type', label: 'Type' }, { key: 'payment_mode', label: 'Mode' }, { key: 'notes', label: 'Description' },
            { key: 'amount', label: 'Amount', type: 'money' }, { key: 'paid_amount', label: 'Paid to vendor', type: 'money' }], rows }]).catch((e) => toast.error(errorMessage(e)))}>Export Excel</Button>
          <Button icon={<Plus className="h-4 w-4" />} onClick={() => setEditing({})}>Add expense</Button>
        </>} />
      {byCat.length > 0 && (
        <div className="mb-4 flex flex-wrap gap-2">{byCat.map(([c, v]) => <span key={c} className="rounded-full bg-white px-3 py-1 text-xs shadow-sm ring-1 ring-slate-200">{c}: <strong>{formatINR(v)}</strong></span>)}</div>
      )}
      <Card bodyClassName="p-0">
        <div className="flex flex-col gap-2 border-b border-slate-100 p-4 lg:flex-row lg:items-center">
          <div className="relative flex-1"><Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input className="input pl-9" placeholder="Description, bill no., vendor, vehicle…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search expenses" /></div>
          <div className="lg:w-52"><CategorySelect value={cat} onChange={setCat} /></div>
          <Select className="lg:w-40" value={type} onChange={(e) => setType(e.target.value)} aria-label="Payment type"><option value="">Paid & credit</option><option value="paid">Paid now</option><option value="credit">Vendor bills</option></Select>
          <DateRange value={range} onChange={setRange} />
        </div>
        {isLoading ? <div className="p-8"><Spinner /></div> : !rows.length ? <EmptyState icon={<Wallet className="h-6 w-6" />} title="No expenses in this period" /> :
          <DataTable columns={cols} rows={rows} onRow={(r) => setEditing(r)} totals={{ amount: rows.reduce((s, r) => s + Number(r.amount), 0) }} />}
      </Card>
      <ExpenseForm expense={editing} onClose={() => setEditing(null)} onSaved={refresh} />
      <ConfirmDialog open={!!deleting} danger title="Delete expense?" confirmLabel="Delete" onClose={() => setDeleting(null)}
        message={<>{deleting?.category_name} {formatINR(deleting?.amount)} on {formatDate(deleting?.expense_date)} will be deleted (kept in the change log). Vendor bills with payments cannot be deleted.</>}
        onConfirm={async () => { try { await del(`/expenses/${deleting.id}`); toast.success('Expense deleted'); setDeleting(null); refresh(); } catch (e) { toast.error(errorMessage(e)); } }} />
    </div>
  );
}

// ======================================================================
// VENDOR PAYMENTS
// ======================================================================
export function VendorPayments() {
  const qc = useQueryClient();
  const [range, setRange] = useState<{ from: string; to: string; preset: RangePreset }>({ ...presetRange('fy'), preset: 'fy' });
  const [open, setOpen] = useState<any | null>(null);
  const [cancel, setCancel] = useState<any | null>(null);
  const { data, isLoading } = useQuery({ queryKey: ['vendor-payments', range], queryFn: () => get<any[]>('/vendor-payments', { from: range.from, to: range.to }) });
  const payables = useQuery({ queryKey: ['expenses', 'unpaid'], queryFn: () => get<any[]>('/expenses', { unpaid: '1' }) });
  const refresh = () => { qc.invalidateQueries({ queryKey: ['vendor-payments'] }); qc.invalidateQueries({ queryKey: ['expenses'] }); qc.invalidateQueries({ queryKey: ['dashboard'] }); };
  const due = (payables.data ?? []).reduce((s, r) => s + Number(r.amount) - Number(r.paid_amount), 0);
  return (
    <div className="space-y-5">
      <PageHeader title="Vendor payments" subtitle="Pay vendor bills (credit expenses), fully or in parts."
        actions={<Button icon={<Plus className="h-4 w-4" />} onClick={() => setOpen({})}>Pay vendor</Button>} />
      <Card title={`Bills due to vendors · ${formatINR(due)}`} bodyClassName="p-0">
        {payables.isLoading ? <div className="p-6"><Spinner /></div> : (
          <DataTable empty="Nothing payable" columns={[
            { key: 'vendor_name', label: 'Vendor', render: (r: any) => <Link className="text-navy-700 underline" to={`/vendors/${r.vendor_id}/ledger`}>{r.vendor_name}</Link> },
            { key: 'bill_no', label: 'Bill no.' }, { key: 'expense_date', label: 'Bill date', type: 'date' }, { key: 'due_date', label: 'Due', type: 'date' },
            { key: 'category_name', label: 'Category' }, { key: 'amount', label: 'Bill', type: 'money' }, { key: 'paid_amount', label: 'Paid', type: 'money' },
            { key: 'bal', label: 'Due', render: (r: any) => formatINR(Number(r.amount) - Number(r.paid_amount)), className: 'text-right' },
          ]} rows={payables.data ?? []} />
        )}
      </Card>
      <Card title="Payments made" actions={<DateRange value={range} onChange={setRange} />} bodyClassName="p-0">
        {isLoading ? <div className="p-6"><Spinner /></div> : (
          <DataTable empty="No payments in this period" onRow={(r) => r.status === 'active' && setOpen(r)} columns={[
            { key: 'payment_number', label: 'No.' }, { key: 'payment_date', label: 'Date', type: 'date' }, { key: 'vendor_name', label: 'Vendor' }, { key: 'mode', label: 'Mode' },
            { key: 'reference_no', label: 'Reference' }, { key: 'amount', label: 'Amount', type: 'money' }, { key: 'unallocated', label: 'Advance', type: 'money' },
            { key: 'status', label: 'Status', render: (r: any) => <Badge tone={statusTone(r.status)}>{r.status}</Badge> },
            { key: 'act', label: '', render: (r: any) => r.status === 'active' && <Button size="sm" variant="ghost" className="text-red-600" icon={<Ban className="h-4 w-4" />} onClick={(e) => { e.stopPropagation(); setCancel(r); }}>Cancel</Button> },
          ]} rows={data ?? []} />
        )}
      </Card>
      <VendorPaymentForm payment={open} onClose={() => setOpen(null)} onSaved={refresh} />
      <ReasonDialog open={!!cancel} title={`Cancel payment ${cancel?.payment_number}?`} confirmLabel="Cancel payment" onClose={() => setCancel(null)}
        message="The bills it paid become due again. The payment stays in history marked cancelled."
        onConfirm={async (reason) => { try { await post(`/vendor-payments/${cancel.id}/cancel`, { reason }); toast.success('Payment cancelled'); setCancel(null); refresh(); } catch (e) { toast.error(errorMessage(e)); } }} />
    </div>
  );
}

function VendorPaymentForm({ payment, onClose, onSaved }: { payment: any | null; onClose: () => void; onSaved: () => void }) {
  const [vendor, setVendor] = useState<{ id: string; name: string } | null>(null);
  const [f, setF] = useState({ payment_date: todayIST(), amount: '', mode: 'Bank Transfer', reference_no: '', notes: '' });
  const [alloc, setAlloc] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const full = useQuery({ queryKey: ['vendor-payment', payment?.id], enabled: !!payment?.id, queryFn: () => get<any>(`/vendor-payments/${payment.id}`) });
  useEffect(() => {
    if (!payment) return;
    if (payment.id && full.data) {
      setVendor({ id: full.data.vendor_id, name: full.data.vendor_name });
      setF({ payment_date: full.data.payment_date, amount: String(Number(full.data.amount)), mode: full.data.mode, reference_no: full.data.reference_no ?? '', notes: full.data.notes ?? '' });
      setAlloc(Object.fromEntries(full.data.allocations.map((a: any) => [a.expense_id, String(Number(a.amount))])));
    } else if (!payment.id) { setVendor(null); setF({ payment_date: todayIST(), amount: '', mode: 'Bank Transfer', reference_no: '', notes: '' }); setAlloc({}); }
  }, [payment, full.data]);
  const bills = useQuery({ queryKey: ['expenses', 'vendor-bills', vendor?.id], enabled: !!vendor?.id, queryFn: () => get<any[]>('/expenses', { vendor_id: vendor!.id, payment_type: 'credit' }) });
  const own = (id: string) => Number((full.data?.allocations ?? []).find((a: any) => a.expense_id === id)?.amount ?? 0);
  const open = (bills.data ?? []).map((b) => ({ ...b, due: round2(Number(b.amount) - Number(b.paid_amount) + own(b.id)) })).filter((b) => b.due > 0.009);
  const allocated = round2(Object.values(alloc).reduce((s, v) => s + num(v), 0));

  async function save() {
    if (!vendor) return toast.error('Select the vendor');
    if (!(num(f.amount) > 0)) return toast.error('Enter the amount');
    if (allocated > num(f.amount) + 0.005) return toast.error('Allocated more than the payment');
    setBusy(true);
    try {
      const body = { ...f, vendor_id: vendor.id, amount: num(f.amount), allocations: Object.entries(alloc).filter(([, v]) => num(v) > 0).map(([expense_id, v]) => ({ expense_id, amount: num(v) })) };
      if (payment?.id) await put(`/vendor-payments/${payment.id}`, body); else await post('/vendor-payments', body);
      toast.success('Vendor payment saved'); onSaved(); onClose();
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
  }
  return (
    <Modal open={!!payment} onClose={onClose} title={payment?.id ? `Edit payment ${payment.payment_number}` : 'Pay vendor'} size="xl"
      footer={<><span className="mr-auto self-center text-sm text-slate-600">Allocated {formatINR(allocated)} of {formatINR(num(f.amount))}</span><Button variant="outline" onClick={onClose}>Cancel</Button><Button loading={busy} onClick={save}>Save payment</Button></>}>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <Field label="Vendor" required className="lg:col-span-2">
          {payment?.id ? <Input value={vendor?.name ?? ''} disabled /> : <VendorPicker value={vendor?.name ?? ''} onChange={(v) => { setVendor(v ? { id: v.id, name: v.name } : null); setAlloc({}); }} />}
        </Field>
        <Field label="Date"><Input type="date" value={f.payment_date} onChange={(e) => setF({ ...f, payment_date: e.target.value })} /></Field>
        <Field label="Amount ₹" required><Input inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></Field>
        <Field label="Mode"><Select value={f.mode} onChange={(e) => setF({ ...f, mode: e.target.value })}>{MODES.map((m) => <option key={m}>{m}</option>)}</Select></Field>
        <Field label="Reference"><Input value={f.reference_no} onChange={(e) => setF({ ...f, reference_no: e.target.value })} /></Field>
        <Field label="Notes" className="sm:col-span-2 lg:col-span-3"><Input value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
      </div>
      {vendor && (
        <div className="mt-4">
          <p className="label">Bills to settle</p>
          {bills.isLoading ? <Spinner /> : !open.length ? <p className="text-sm text-slate-500">No unpaid bills for this vendor. The payment will be kept as advance.</p> : (
            <table className="min-w-full text-sm"><tbody className="divide-y divide-slate-100">
              {open.map((b) => (
                <tr key={b.id}><td className="py-2">{formatDate(b.expense_date)}</td><td>{b.bill_no ?? '—'}</td><td>{b.category_name}</td><td className="text-right">due {formatINR(b.due)}</td>
                  <td className="pl-3"><Input className="w-32" inputMode="decimal" aria-label="Allocate" value={alloc[b.id] ?? ''} onChange={(e) => setAlloc({ ...alloc, [b.id]: e.target.value })} /></td></tr>
              ))}
            </tbody></table>
          )}
        </div>
      )}
    </Modal>
  );
}
