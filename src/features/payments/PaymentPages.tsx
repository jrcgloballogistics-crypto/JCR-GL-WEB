import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Ban, FileSpreadsheet, IndianRupee, Plus, Save, Search, Wand2 } from 'lucide-react';
import { ApiError, errorMessage, get, post, put } from '@/lib/api';
import { exportExcel } from '@/lib/excel';
import { companyFor, companyImages, useCompanySettings } from '@/lib/settings';
import { formatDate, formatDateTime, formatINR, todayIST } from '@/lib/format';
import { num, round2 } from '@shared/money';
import { ledgerDoc } from '@shared/pdf';
import { dmy, money } from '@shared/format';
import type { Party } from '@/lib/types';
import { Badge, Button, Card, EmptyState, Field, Input, PageHeader, Select, Spinner, Textarea } from '@/components/ui';
import { Combobox } from '@/components/Combobox';
import { DataTable, DateRange, DocActions, KeyVal, ReasonDialog, presetRange, statusTone, type RangePreset } from '@/components/common';
import { PartyFilter } from '@/components/pickers';
import { HistoryPanel } from '@/components/HistoryPanel';
import { DocumentsPanel } from '@/features/documents/DocumentsPanel';
import { useDebounced } from '@/features/masters/MasterPage';
import { buildReceiptPdf, receiptMessage } from '@/features/billing/billingPdf';

export const MODES = ['Cash', 'Bank Transfer', 'UPI', 'Cheque', 'NEFT/RTGS', 'Other'];

export function PaymentList() {
  const nav = useNavigate();
  const [range, setRange] = useState<{ from: string; to: string; preset: RangePreset }>({ ...presetRange('this_month'), preset: 'this_month' });
  const [q, setQ] = useState('');
  const [party, setParty] = useState('');
  const [mode, setMode] = useState('');
  const f = { q: useDebounced(q), from: range.from, to: range.to, party_id: party, mode };
  const { data, isLoading } = useQuery({ queryKey: ['payments', f], placeholderData: keepPreviousData, queryFn: () => get<{ rows: any[] }>('/payments', { ...f, pageSize: 1000 }) });
  const rows = data?.rows ?? [];
  const live = rows.filter((r) => r.status === 'active');
  const cols = [
    { key: 'receipt_number', label: 'Receipt', render: (r: any) => <span className="font-semibold text-navy-700">{r.receipt_number ?? '—'}</span> },
    { key: 'payment_date', label: 'Date', type: 'date' as const }, { key: 'party_name', label: 'Party' }, { key: 'mode', label: 'Mode' },
    { key: 'reference_no', label: 'Reference' }, { key: 'invoice_numbers', label: 'Invoices', render: (r: any) => <span className="text-xs">{r.invoice_numbers ?? <Badge tone="amber">On account</Badge>}</span> },
    { key: 'amount', label: 'Amount', type: 'money' as const }, { key: 'tds_amount', label: 'TDS', type: 'money' as const },
    { key: 'unallocated', label: 'Unadjusted', type: 'money' as const },
    { key: 'status', label: 'Status', render: (r: any) => <Badge tone={statusTone(r.status)}>{r.status}</Badge> },
  ];
  return (
    <div>
      <PageHeader title="Payments received" subtitle="Receipts from parties, adjusted against invoices. Unadjusted amounts are kept as advance."
        actions={<>
          <Button variant="outline" icon={<FileSpreadsheet className="h-4 w-4" />} onClick={() => exportExcel(`Receipts ${todayIST()}`, [{ name: 'Receipts', columns: cols.filter((c) => !c.render || c.key === 'receipt_number' || c.key === 'invoice_numbers').map((c) => ({ key: c.key, label: c.label, type: c.type })), rows }]).catch((e) => toast.error(errorMessage(e)))}>Export Excel</Button>
          <Button icon={<Plus className="h-4 w-4" />} onClick={() => nav('/payments/new')}>Record payment</Button>
        </>} />
      <Card bodyClassName="p-0">
        <div className="flex flex-col gap-2 border-b border-slate-100 p-4 lg:flex-row lg:items-center">
          <div className="relative flex-1"><Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input className="input pl-9" placeholder="Receipt no., cheque / UTR / UPI reference, party…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search payments" /></div>
          <div className="w-full lg:w-60"><PartyFilter label="" onChange={(id) => setParty(id)} /></div>
          <Select className="lg:w-40" value={mode} onChange={(e) => setMode(e.target.value)} aria-label="Mode"><option value="">All modes</option>{MODES.map((m) => <option key={m}>{m}</option>)}</Select>
          <DateRange value={range} onChange={setRange} />
        </div>
        {isLoading ? <div className="p-8"><Spinner /></div> : !rows.length ? <EmptyState icon={<IndianRupee className="h-6 w-6" />} title="No receipts in this period" /> :
          <DataTable columns={cols} rows={rows} onRow={(r) => nav(`/payments/${r.id}`)}
            totals={{ amount: live.reduce((s, r) => s + Number(r.amount), 0), tds_amount: live.reduce((s, r) => s + Number(r.tds_amount), 0), unallocated: live.reduce((s, r) => s + Number(r.unallocated), 0) }} />}
      </Card>
    </div>
  );
}

export function PaymentForm() {
  const { id } = useParams();
  const isNew = !id;
  const nav = useNavigate();
  const qc = useQueryClient();
  const [sp] = useSearchParams();
  const settings = useCompanySettings();
  const existing = useQuery({ queryKey: ['payment', id], queryFn: () => get<any>(`/payments/${id}`), enabled: !isNew });
  const [editMode, setEditMode] = useState(isNew);
  const [party, setParty] = useState<Party | null>(null);
  const [partyText, setPartyText] = useState('');
  const [f, setF] = useState({ receipt_number: '', payment_date: todayIST(), amount: '', tds_amount: '', mode: 'Bank Transfer', reference_no: '', notes: '' });
  const [alloc, setAlloc] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [dupWarn, setDupWarn] = useState<string | null>(null);
  const [cancelOpen, setCancelOpen] = useState(false);

  // preselect from ?party=&invoice=
  useEffect(() => {
    const pid = sp.get('party');
    if (!isNew || !pid) return;
    get<Party>(`/m/parties/${pid}`).then((p) => { setParty(p); setPartyText(p.name); }).catch(() => {});
  }, [isNew, sp]);

  useEffect(() => {
    const p = existing.data;
    if (!p) return;
    setParty({ id: p.party_id, name: p.party_name } as Party);
    setPartyText(p.party_name);
    setF({ receipt_number: p.receipt_number ?? '', payment_date: p.payment_date, amount: String(Number(p.amount)), tds_amount: Number(p.tds_amount) ? String(Number(p.tds_amount)) : '', mode: p.mode, reference_no: p.reference_no ?? '', notes: p.notes ?? '' });
    setAlloc(Object.fromEntries(p.allocations.map((a: any) => [a.invoice_id, String(Number(a.amount))])));
  }, [existing.data]);

  const openInv = useQuery({ queryKey: ['invoices', 'open', party?.id], queryFn: () => get<any[]>('/invoices/open', { party_id: party!.id }), enabled: !!party?.id && editMode });
  const invoices = useMemo(() => {
    const list = [...(openInv.data ?? [])];
    for (const a of existing.data?.allocations ?? []) {
      if (!list.some((x) => x.id === a.invoice_id)) list.push({ id: a.invoice_id, invoice_number: a.invoice_number, invoice_date: a.invoice_date, grand_total: a.grand_total, balance: 0 });
    }
    return list.map((x) => ({ ...x, available: Number(x.balance) + Number((existing.data?.allocations ?? []).find((a: any) => a.invoice_id === x.id)?.amount ?? 0) }));
  }, [openInv.data, existing.data]);

  useEffect(() => {
    const inv = sp.get('invoice');
    if (isNew && inv && openInv.data && !Object.keys(alloc).length) {
      const x = openInv.data.find((i) => i.id === inv);
      if (x) { setAlloc({ [inv]: String(Number(x.balance)) }); setF((ff) => ({ ...ff, amount: ff.amount || String(Number(x.balance)) })); }
    }
  }, [openInv.data]); // eslint-disable-line react-hooks/exhaustive-deps

  const total = num(f.amount) + num(f.tds_amount);
  const allocated = round2(Object.values(alloc).reduce((s, v) => s + num(v), 0));
  const unallocated = round2(total - allocated);

  function autoAllocate() {
    let left = total;
    const next: Record<string, string> = {};
    for (const inv of [...invoices].sort((a, b) => a.invoice_date.localeCompare(b.invoice_date))) {
      if (left <= 0) break;
      const take = round2(Math.min(left, inv.available));
      if (take > 0) { next[inv.id] = String(take); left = round2(left - take); }
    }
    setAlloc(next);
  }

  async function save(force = false) {
    if (!party?.id) return toast.error('Select the party');
    if (!(num(f.amount) > 0)) return toast.error('Enter the amount received');
    if (unallocated < -0.005) return toast.error('Adjusted amount is more than amount + TDS');
    for (const inv of invoices) if (num(alloc[inv.id] ?? '') > inv.available + 0.005) return toast.error(`Invoice ${inv.invoice_number}: only ${formatINR(inv.available)} is due`);
    setSaving(true);
    try {
      const body = { ...f, party_id: party.id, amount: num(f.amount), tds_amount: num(f.tds_amount), auto_number: true, force,
        allocations: Object.entries(alloc).filter(([, v]) => num(v) > 0).map(([invoice_id, v]) => ({ invoice_id, amount: num(v) })) };
      const p = isNew ? await post<any>('/payments', body) : await put<any>(`/payments/${id}`, body);
      qc.invalidateQueries({ queryKey: ['payments'] }); qc.invalidateQueries({ queryKey: ['invoices'] }); qc.invalidateQueries({ queryKey: ['invoice'] }); qc.invalidateQueries({ queryKey: ['dashboard'] }); qc.invalidateQueries({ queryKey: ['payment', p.id] });
      toast.success(`Receipt ${p.receipt_number ?? ''} saved`);
      setDupWarn(null);
      if (isNew) nav(`/payments/${p.id}`, { replace: true }); else setEditMode(false);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'possible_duplicate') setDupWarn(e.message);
      else toast.error(errorMessage(e));
    } finally { setSaving(false); }
  }

  if (!isNew && existing.isLoading) return <div className="p-10"><Spinner /></div>;
  const p = existing.data;

  if (!isNew && p && !editMode) {
    return (
      <div className="space-y-5">
        <PageHeader title={`Receipt ${p.receipt_number ?? ''}`} subtitle={`${formatDate(p.payment_date)} · ${p.party_name}`} actions={<Badge tone={statusTone(p.status)}>{p.status}</Badge>} />
        {p.status === 'cancelled' && <Card><p className="text-sm text-red-700">Cancelled {formatDateTime(p.cancelled_at)}: {p.cancel_reason}</p></Card>}
        <Card title="Document" actions={p.status === 'active' && <div className="flex gap-2">
          <Button variant="outline" onClick={() => setEditMode(true)}>Edit / re-allocate</Button>
          <Button variant="outline" className="text-red-600" icon={<Ban className="h-4 w-4" />} onClick={() => setCancelOpen(true)}>Cancel receipt</Button>
        </div>}>
          <DocActions fileName={`Receipt-${p.receipt_number ?? p.id.slice(0, 8)}`} build={() => buildReceiptPdf(p)} whatsapp={{ message: receiptMessage(p, settings.data?.company_name ?? '') }} />
        </Card>
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
          <Card title="Details">
            <KeyVal label="Party" value={<Link className="text-navy-700 underline" to={`/ledger/${p.party_id}`}>{p.party_name}</Link>} />
            <KeyVal label="Mode" value={p.mode} /><KeyVal label="Reference" value={p.reference_no ?? '—'} />
            <KeyVal label="Amount received" value={formatINR(p.amount)} strong /><KeyVal label="TDS" value={formatINR(p.tds_amount)} />
            <KeyVal label="Not yet adjusted (advance)" value={formatINR(p.unallocated)} /><KeyVal label="Notes" value={p.notes ?? '—'} />
          </Card>
          <Card title="Adjusted against" bodyClassName="p-0">
            <DataTable empty="Not adjusted against any invoice (advance / on account)" onRow={(r) => nav(`/billing/${r.invoice_id}`)} columns={[
              { key: 'invoice_number', label: 'Invoice' }, { key: 'invoice_date', label: 'Date', type: 'date' }, { key: 'grand_total', label: 'Invoice total', type: 'money' }, { key: 'amount', label: 'Adjusted', type: 'money' },
            ]} rows={p.allocations} />
          </Card>
        </div>
        <Card><DocumentsPanel link={{ payment_id: p.id }} defaultCategory="Payment proof" /></Card>
        <HistoryPanel table="payments" id={p.id} />
        <ReasonDialog open={cancelOpen} title="Cancel this receipt?" confirmLabel="Cancel receipt" onClose={() => setCancelOpen(false)}
          message="The receipt stays in history marked cancelled and its adjustments are reversed, so the invoices become due again."
          onConfirm={async (reason) => { try { await post(`/payments/${p.id}/cancel`, { reason }); toast.success('Receipt cancelled'); setCancelOpen(false); qc.invalidateQueries({ queryKey: ['payment', id] }); qc.invalidateQueries({ queryKey: ['invoices'] }); } catch (e) { toast.error(errorMessage(e)); } }} />
      </div>
    );
  }

  return (
    <div className="space-y-5 pb-24">
      <PageHeader title={isNew ? 'Record payment received' : `Edit receipt ${p?.receipt_number ?? ''}`} subtitle="Adjust the amount against one or more invoices. Anything left is kept as advance for the party." />
      <Card title="Payment">
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-4">
          <Field label="Party" required className="md:col-span-2">
            <Combobox<Party> value={partyText} placeholder="Search party" disabled={!isNew}
              onTextChange={(t) => { setPartyText(t); if (!t) setParty(null); }}
              onSelect={(o) => { if (o) { setParty(o.data); setPartyText(o.data.name); setAlloc({}); } }}
              search={async (q) => (await get<{ rows: Party[] }>('/m/parties', { q, pageSize: 15 })).rows.map((x) => ({ id: x.id, label: x.name, sublabel: x.gstin ?? undefined, data: x }))} />
          </Field>
          <Field label="Date" required><Input type="date" value={f.payment_date} onChange={(e) => setF({ ...f, payment_date: e.target.value })} /></Field>
          <Field label="Receipt no." hint="Blank = automatic"><Input value={f.receipt_number} onChange={(e) => setF({ ...f, receipt_number: e.target.value })} /></Field>
          <Field label="Amount received ₹" required><Input inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></Field>
          <Field label="TDS deducted by party ₹" hint="Counts towards settling the invoice; not cash"><Input inputMode="decimal" value={f.tds_amount} onChange={(e) => setF({ ...f, tds_amount: e.target.value })} /></Field>
          <Field label="Mode" required><Select value={f.mode} onChange={(e) => setF({ ...f, mode: e.target.value })}>{MODES.map((m) => <option key={m}>{m}</option>)}</Select></Field>
          <Field label="Cheque / UTR / UPI reference"><Input value={f.reference_no} onChange={(e) => setF({ ...f, reference_no: e.target.value })} /></Field>
          <Field label="Remarks" className="md:col-span-2 lg:col-span-4"><Textarea value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
        </div>
      </Card>
      {party && (
        <Card title="Adjust against invoices" actions={<Button size="sm" variant="secondary" icon={<Wand2 className="h-4 w-4" />} onClick={autoAllocate} disabled={!total}>Auto (oldest first)</Button>} bodyClassName="p-0">
          {openInv.isLoading ? <div className="p-6"><Spinner /></div> : !invoices.length ? <p className="p-4 text-sm text-slate-500">No outstanding invoices for this party. The full amount will be kept as advance.</p> : (
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-slate-100 text-sm">
                <thead className="bg-slate-50"><tr>{['Invoice', 'Date', 'Total', 'Due now', 'Adjust ₹'].map((x) => <th key={x} className="th">{x}</th>)}</tr></thead>
                <tbody className="divide-y divide-slate-100">
                  {invoices.map((inv) => (
                    <tr key={inv.id}>
                      <td className="td font-semibold">{inv.invoice_number}</td><td className="td">{formatDate(inv.invoice_date)}</td>
                      <td className="td">{formatINR(inv.grand_total)}</td><td className="td">{formatINR(inv.available)}</td>
                      <td className="td"><Input className="w-36" inputMode="decimal" value={alloc[inv.id] ?? ''} aria-label={`Adjust ${inv.invoice_number}`}
                        onChange={(e) => setAlloc({ ...alloc, [inv.id]: e.target.value })} invalid={num(alloc[inv.id] ?? '') > inv.available + 0.005} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}
      {dupWarn && (
        <Card><div className="flex flex-wrap items-center gap-3 text-sm text-amber-900"><span className="flex-1">{dupWarn}</span>
          <Button variant="outline" onClick={() => setDupWarn(null)}>No, go back</Button><Button variant="danger" loading={saving} onClick={() => save(true)}>Yes, save anyway</Button></div></Card>
      )}
      <div className="fixed inset-x-0 bottom-0 z-20 border-t border-slate-200 bg-white/95 px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur lg:left-64">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-end gap-2">
          <span className="mr-auto text-sm text-slate-600">Total {formatINR(total)} · adjusted {formatINR(allocated)} · <span className={unallocated < 0 ? 'text-red-600' : ''}>advance {formatINR(unallocated)}</span></span>
          <Button variant="outline" onClick={() => (isNew ? nav(-1) : setEditMode(false))}>Cancel</Button>
          <Button loading={saving} icon={<Save className="h-4 w-4" />} onClick={() => save()}>Save receipt</Button>
        </div>
      </div>
    </div>
  );
}

// ======================================================================
// Ledger (party & vendor)
// ======================================================================
export function LedgerPage({ kind }: { kind: 'party' | 'vendor' }) {
  const params = useParams();
  const id = kind === 'party' ? params.partyId : params.vendorId;
  const nav = useNavigate();
  const settings = useCompanySettings();
  const [range, setRange] = useState<{ from: string; to: string; preset: RangePreset }>({ ...presetRange('fy'), preset: 'fy' });
  const { data: l, isLoading, error } = useQuery({
    queryKey: ['ledger', kind, id, range.from, range.to], enabled: !!id,
    queryFn: () => get<any>(`/ledger/${kind}/${id}`, { from: range.from, to: range.to }),
  });
  const who = l ? (kind === 'party' ? l.party : l.vendor) : null;
  const balText = (b: number) => (kind === 'party' ? (b >= 0 ? `${formatINR(b)} Dr` : `${formatINR(-b)} Cr`) : (b >= 0 ? `${formatINR(b)} Cr` : `${formatINR(-b)} Dr`));

  const picker = (
    <div className="w-full sm:w-72">
      {kind === 'party' ? <PartyFilter label={who?.name ?? ''} placeholder="Choose party…" onChange={(pid) => pid && nav(`/ledger/${pid}`)} />
        : <VendorChooser onPick={(vid) => nav(`/vendors/${vid}/ledger`)} />}
    </div>
  );
  if (!id) return (<div><PageHeader title={kind === 'party' ? 'Party ledger' : 'Vendor ledger'} subtitle="Choose whose statement to open" /><Card>{picker}</Card></div>);

  const build = async () => {
    const co = await companyFor(); // always the latest saved company details
    return ledgerDoc(l, co, kind, { logo: (await companyImages(co)).logo });
  };
  const message = l ? [settings.data?.company_name ? `*${settings.data.company_name}*` : '', `Account statement for ${who.name}`, `${l.from ? dmy(l.from) : 'Beginning'} to ${l.to ? dmy(l.to) : 'today'}`,
    kind === 'party' ? (l.closing >= 0 ? `Balance due: ₹${money(l.closing)}` : `Advance with us: ₹${money(-l.closing)}`) : `Balance payable: ₹${money(l.closing)}`, 'Statement PDF attached.'].filter(Boolean).join('\n') : '';

  return (
    <div className="space-y-5">
      <PageHeader title={`${kind === 'party' ? 'Party' : 'Vendor'} ledger${who ? `: ${who.name}` : ''}`} subtitle={kind === 'party' ? 'Debit = invoices & debit notes (receivable) · Credit = receipts, TDS & credit notes' : 'Credit = bills on credit (payable) · Debit = payments made'}
        actions={picker} />
      <Card>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <DateRange value={range} onChange={setRange} />
          {l && <div className="flex flex-wrap gap-2">
            <DocActions fileName={`Ledger-${who.name}`} build={build} whatsapp={{ message, phone: who.mobile }} />
            <Button variant="outline" icon={<FileSpreadsheet className="h-4 w-4" />} onClick={() => exportExcel(`Ledger ${who.name}`, [{ name: 'Ledger', columns: [
              { key: 'date', label: 'Date', type: 'date' }, { key: 'type', label: 'Type' }, { key: 'number', label: 'No.' }, { key: 'description', label: 'Particulars' },
              { key: 'debit', label: 'Debit', type: 'money' }, { key: 'credit', label: 'Credit', type: 'money' }, { key: 'balance', label: 'Balance', type: 'money' }],
              rows: [{ date: l.from, type: 'Opening', balance: l.opening }, ...l.entries], totals: l.totals }]).catch((e) => toast.error(errorMessage(e)))}>Excel</Button>
          </div>}
        </div>
      </Card>
      {isLoading ? <Spinner /> : error ? <Card><p className="text-red-600">{errorMessage(error)}</p></Card> : l && (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Card><p className="text-xs uppercase text-slate-500">Opening</p><p className="text-lg font-bold">{balText(l.opening)}</p></Card>
            <Card><p className="text-xs uppercase text-slate-500">{kind === 'party' ? 'Billed (Dr)' : 'Paid (Dr)'}</p><p className="text-lg font-bold">{formatINR(l.totals.debit)}</p></Card>
            <Card><p className="text-xs uppercase text-slate-500">{kind === 'party' ? 'Received (Cr)' : 'Bills (Cr)'}</p><p className="text-lg font-bold">{formatINR(l.totals.credit)}</p></Card>
            <Card><p className="text-xs uppercase text-slate-500">{kind === 'party' ? (l.closing >= 0 ? 'Receivable' : 'Advance held (payable)') : (l.closing >= 0 ? 'Payable' : 'Advance paid')}</p>
              <p className={`text-lg font-bold ${l.closing > 0 ? 'text-red-700' : 'text-emerald-700'}`}>{formatINR(Math.abs(l.closing))}</p></Card>
          </div>
          <Card bodyClassName="p-0">
            <DataTable rowKey={(r, i) => `${r.ref_id}-${i}`} empty="No transactions in this period"
              onRow={(r) => r.ref_id && nav(r.type === 'Invoice' ? `/billing/${r.ref_id}` : r.type === 'Receipt' ? `/payments/${r.ref_id}` : r.type === 'Payment' ? `/vendors/payments` : r.type === 'Bill' ? '/expenses' : '/billing/notes')}
              columns={[
                { key: 'date', label: 'Date', type: 'date' }, { key: 'type', label: 'Type' }, { key: 'number', label: 'No.' }, { key: 'description', label: 'Particulars', className: 'whitespace-normal' },
                { key: 'debit', label: 'Debit', render: (r: any) => (r.debit ? formatINR(r.debit) : '') , className: 'text-right' },
                { key: 'credit', label: 'Credit', render: (r: any) => (r.credit ? formatINR(r.credit) : ''), className: 'text-right' },
                { key: 'balance', label: 'Balance', render: (r: any) => balText(r.balance), className: 'text-right' },
              ]} rows={l.entries} />
          </Card>
          {kind === 'party' && l.unbilled_lrs.length > 0 && (
            <Card title={`Not yet invoiced (memo, not in balance): ${l.unbilled_lrs.length} LR(s)`}>
              <ul className="text-sm">{l.unbilled_lrs.map((u: any) => <li key={u.id}><Link className="text-navy-700 underline" to={`/lr/${u.id}`}>GR {u.lr_number}</Link> · {formatDate(u.lr_date)} · {u.delivery_station} · {formatINR(u.total_amount)}</li>)}</ul>
            </Card>
          )}
          {kind === 'party' && l.unallocated_receipts > 0 && <p className="text-sm text-slate-600">Receipts not yet adjusted against invoices: {formatINR(l.unallocated_receipts)}. Adjust them from the receipt page.</p>}
          {kind === 'vendor' && l.direct_paid_purchases > 0 && <p className="text-sm text-slate-600">Purchases from this vendor paid on the spot in this period (not in the balance): {formatINR(l.direct_paid_purchases)}</p>}
        </>
      )}
    </div>
  );
}

function VendorChooser({ onPick }: { onPick: (id: string) => void }) {
  const [t, setT] = useState('');
  return (
    <Combobox value={t} placeholder="Choose vendor…" onTextChange={setT} onSelect={(o) => o && onPick(o.id)}
      search={async (q) => (await get<{ rows: any[] }>('/m/vendors', { q, pageSize: 15 })).rows.map((v) => ({ id: v.id, label: v.name, data: v }))} />
  );
}
