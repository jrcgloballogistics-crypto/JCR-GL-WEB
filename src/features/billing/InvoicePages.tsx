import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Ban, FilePlus2, FileSpreadsheet, IndianRupee, Pencil, ReceiptText, Search } from 'lucide-react';
import { errorMessage, get, post } from '@/lib/api';
import { exportExcel } from '@/lib/excel';
import { formatDate, formatDateTime, formatINR, todayIST, vehicleFmt } from '@/lib/format';
import { Badge, Button, Card, EmptyState, Field, Input, Modal, PageHeader, Select, Spinner, Textarea } from '@/components/ui';
import { DataTable, DateRange, DocActions, KeyVal, ReasonDialog, presetRange, statusTone, type RangePreset } from '@/components/common';
import { PartyFilter } from '@/components/pickers';
import { HistoryPanel } from '@/components/HistoryPanel';
import { DocumentsPanel } from '@/features/documents/DocumentsPanel';
import { useDebounced } from '@/features/masters/MasterPage';
import { buildInvoicePdf, buildNotePdf, invoiceMessage } from './billingPdf';
import { hoursText, waitingHours } from '@shared/detention';

export function InvoiceList() {
  const nav = useNavigate();
  const [range, setRange] = useState<{ from: string; to: string; preset: RangePreset }>({ ...presetRange('fy'), preset: 'fy' });
  const [q, setQ] = useState('');
  const [party, setParty] = useState('');
  const [status, setStatus] = useState('');
  const [outstanding, setOutstanding] = useState(false);
  const f = { q: useDebounced(q), from: range.from, to: range.to, party_id: party, status, outstanding: outstanding ? '1' : '' };
  const { data, isLoading, error } = useQuery({ queryKey: ['invoices', f], placeholderData: keepPreviousData, queryFn: () => get<{ rows: any[]; count: number }>('/invoices', { ...f, pageSize: 500 }) });
  const rows = data?.rows ?? [];
  const live = rows.filter((r) => r.status !== 'cancelled');
  const totals = { grand_total: live.reduce((s, r) => s + Number(r.grand_total), 0), amount_paid: live.reduce((s, r) => s + Number(r.amount_paid), 0), balance: live.reduce((s, r) => s + Number(r.balance), 0) };
  const cols = [
    { key: 'invoice_number', label: 'Invoice', render: (r: any) => <span className="font-semibold text-navy-700">{r.invoice_number}</span> },
    { key: 'invoice_date', label: 'Date', type: 'date' as const },
    { key: 'party_name', label: 'Party' },
    { key: 'lr_numbers', label: 'LRs', render: (r: any) => <span className="text-xs">{r.lr_numbers ?? '—'}</span> },
    { key: 'grand_total', label: 'Total', type: 'money' as const },
    { key: 'amount_paid', label: 'Received', type: 'money' as const },
    { key: 'balance', label: 'Balance', type: 'money' as const },
    { key: 'status', label: 'Status', render: (r: any) => <Badge tone={r.status === 'cancelled' ? 'red' : Number(r.balance) <= 0.009 ? 'green' : 'amber'}>{r.status === 'cancelled' ? 'cancelled' : Number(r.balance) <= 0.009 ? 'paid' : Number(r.amount_paid) > 0 ? 'part paid' : 'unpaid'}</Badge> },
  ];
  return (
    <div>
      <PageHeader title="Billing" subtitle="Tax invoices raised from LRs. Balances update automatically from receipts and notes."
        actions={<>
          <Button variant="outline" onClick={() => nav('/billing/notes')}>Credit / debit notes</Button>
          <Button variant="outline" icon={<FileSpreadsheet className="h-4 w-4" />} onClick={() => exportExcel(`Invoices ${todayIST()}`, [{ name: 'Invoices', columns: [
            { key: 'invoice_number', label: 'Invoice' }, { key: 'invoice_date', label: 'Date', type: 'date' }, { key: 'party_name', label: 'Party' }, { key: 'party_gstin', label: 'GSTIN' },
            { key: 'lr_numbers', label: 'LRs' }, { key: 'taxable_value', label: 'Taxable', type: 'money' }, { key: 'cgst_amount', label: 'CGST', type: 'money' }, { key: 'sgst_amount', label: 'SGST', type: 'money' },
            { key: 'igst_amount', label: 'IGST', type: 'money' }, { key: 'grand_total', label: 'Total', type: 'money' }, { key: 'amount_paid', label: 'Received', type: 'money' },
            { key: 'balance', label: 'Balance', type: 'money' }, { key: 'status', label: 'Status' }], rows }]).catch((e) => toast.error(errorMessage(e)))}>Export Excel</Button>
          <Button icon={<FilePlus2 className="h-4 w-4" />} onClick={() => nav('/billing/new')}>New invoice</Button>
        </>} />
      <Card bodyClassName="p-0">
        <div className="flex flex-col gap-2 border-b border-slate-100 p-4 lg:flex-row lg:items-center">
          <div className="relative flex-1"><Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input className="input pl-9" placeholder="Invoice no., party, GSTIN, LR no., vehicle…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search invoices" /></div>
          <div className="w-full lg:w-60"><PartyFilter label="" onChange={(id) => setParty(id)} /></div>
          <Select className="lg:w-36" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status"><option value="">All</option><option value="issued">Issued</option><option value="cancelled">Cancelled</option></Select>
          <label className="flex items-center gap-1.5 whitespace-nowrap text-sm"><input type="checkbox" checked={outstanding} onChange={(e) => setOutstanding(e.target.checked)} /> Outstanding only</label>
          <DateRange value={range} onChange={setRange} />
        </div>
        {error ? <p className="p-4 text-red-600">{errorMessage(error)}</p> : isLoading ? <div className="p-8"><Spinner /></div> :
          !rows.length ? <EmptyState icon={<ReceiptText className="h-6 w-6" />} title="No invoices" text="Create an invoice from finalised LRs." action={<Button onClick={() => nav('/billing/new')}>New invoice</Button>} /> :
          <DataTable columns={cols} rows={rows} totals={totals} onRow={(r) => nav(`/billing/${r.id}`)} />}
      </Card>
    </div>
  );
}

export function InvoiceView() {
  const { id } = useParams();
  const nav = useNavigate();
  const qc = useQueryClient();
  const { data: inv, isLoading, error } = useQuery({ queryKey: ['invoice', id], queryFn: () => get<any>(`/invoices/${id}`) });
  const [cancelOpen, setCancelOpen] = useState(false);
  const [noteOpen, setNoteOpen] = useState<'credit' | 'debit' | null>(null);
  const [copy, setCopy] = useState('Original for recipient');
  if (isLoading) return <div className="p-10"><Spinner /></div>;
  if (error || !inv) return <Card><p className="text-red-600">{errorMessage(error)}</p></Card>;
  const refresh = () => { qc.invalidateQueries({ queryKey: ['invoice', id] }); qc.invalidateQueries({ queryKey: ['invoices'] }); qc.invalidateQueries({ queryKey: ['lrs'] }); qc.invalidateQueries({ queryKey: ['dashboard'] }); };
  const activeAlloc = inv.allocations.filter((a: any) => a.status === 'active');
  const canEdit = inv.status !== 'cancelled' && !activeAlloc.length && !inv.party_notes.some((n: any) => n.status === 'active');

  return (
    <div className="space-y-5">
      <PageHeader title={`Invoice ${inv.invoice_number}`} subtitle={`${formatDate(inv.invoice_date)} · ${inv.party_name}`}
        actions={<Badge tone={statusTone(inv.status)}>{inv.status}</Badge>} />
      {inv.status === 'cancelled' && <Card><p className="text-sm text-red-700"><strong>Cancelled</strong> {formatDateTime(inv.cancelled_at)}: {inv.cancel_reason}. Its LRs are free to bill again.</p></Card>}

      <Card title="Document" actions={<div className="flex flex-wrap gap-2">
        {canEdit && <Button variant="outline" icon={<Pencil className="h-4 w-4" />} onClick={() => nav(`/billing/${inv.id}/edit`)}>Edit</Button>}
        {inv.status !== 'cancelled' && Number(inv.balance) > 0.009 && <Button icon={<IndianRupee className="h-4 w-4" />} onClick={() => nav(`/payments/new?party=${inv.party_id}&invoice=${inv.id}`)}>Record payment</Button>}
        {inv.status !== 'cancelled' && <><Button variant="outline" onClick={() => setNoteOpen('credit')}>Credit note</Button><Button variant="outline" onClick={() => setNoteOpen('debit')}>Debit note</Button></>}
        {inv.status !== 'cancelled' && <Button variant="outline" className="text-red-600" icon={<Ban className="h-4 w-4" />} onClick={() => setCancelOpen(true)}>Cancel</Button>}
      </div>}>
        <div className="mb-3 flex items-center gap-2 text-sm">
          <span className="text-slate-500">Copy:</span>
          <Select className="w-64" value={copy} onChange={(e) => setCopy(e.target.value)} aria-label="Invoice copy"><option>Original for recipient</option><option>Duplicate for transporter</option><option>Triplicate for supplier</option></Select>
        </div>
        <DocActions fileName={`Invoice-${inv.invoice_number.replace(/[\\/]/g, '-')}`} build={() => buildInvoicePdf(inv, copy)} whatsapp={{ message: invoiceMessage(inv) }} />
        {!canEdit && inv.status !== 'cancelled' && <p className="mt-3 text-xs text-slate-500">Editing is locked because payments or notes are recorded against this invoice. Use a credit/debit note for corrections.</p>}
      </Card>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        <Card title="Bill to"><p className="font-semibold">{inv.party_name}</p><p className="text-sm text-slate-600">{inv.party_address}</p><p className="text-xs">GSTIN {inv.party_gstin ?? '—'} · {inv.party_state} ({inv.party_state_code})</p>
          <Link className="mt-2 inline-block text-sm text-navy-700 underline" to={`/ledger/${inv.party_id}`}>Party ledger</Link></Card>
        <Card title="Amounts">
          <KeyVal label="Taxable" value={formatINR(inv.taxable_value)} />
          {inv.tax_type === 'intra' && <><KeyVal label={`CGST ${Number(inv.cgst_rate)}%`} value={formatINR(inv.cgst_amount)} /><KeyVal label={`SGST ${Number(inv.sgst_rate)}%`} value={formatINR(inv.sgst_amount)} /></>}
          {inv.tax_type === 'inter' && <KeyVal label={`IGST ${Number(inv.igst_rate)}%`} value={formatINR(inv.igst_amount)} />}
          {inv.tax_type === 'rcm' && <KeyVal label="GST" value="Reverse charge (party pays)" />}
          <KeyVal label="Round off" value={formatINR(inv.round_off)} />
          <KeyVal label="Grand total" value={formatINR(inv.grand_total)} strong />
        </Card>
        <Card title="Settlement">
          <KeyVal label="Received (incl. TDS)" value={formatINR(inv.amount_paid)} />
          <KeyVal label="Credit notes" value={formatINR(inv.credit_total)} />
          <KeyVal label="Debit notes" value={formatINR(inv.debit_total)} />
          <KeyVal label="Balance due" value={formatINR(inv.balance)} strong />
          <KeyVal label="Due date" value={formatDate(inv.due_date)} />
        </Card>
      </div>

      <Card title="Lines" bodyClassName="p-0">
        <DataTable rowKey={(r) => r.id} columns={[
          { key: 'line_no', label: '#' },
          { key: 'lr_number', label: 'LR', render: (r: any) => (r.lr_id ? <Link className="text-navy-700 underline" to={`/lr/${r.lr_id}`}>{r.lr_number}</Link> : '—') },
          { key: 'vehicle_number', label: 'Vehicle', render: (r: any) => vehicleFmt(r.vehicle_number) || '—' },
          { key: 'route', label: 'Route', render: (r: any) => [r.from_station, r.to_station].filter(Boolean).join(' → ') || '—' },
          { key: 'description', label: 'Description', className: 'whitespace-normal min-w-[14rem]', render: (r: any) => (
            <div>
              <div>{r.description ?? '—'}</div>
              {r.line_type === 'detention' && (
                <div className="mt-0.5 text-xs text-slate-500">
                  {r.detention_lr_number ? `LR ${r.detention_lr_number} · ` : ''}waiting {hoursText(Number(r.detention_total_hours))}, free {hoursText(Number(r.detention_free_hours))},
                  chargeable {Number(r.detention_chargeable_hours)} h · calculated {formatINR(r.detention_calculated_amount)}
                  {r.detention_adjustment_reason && <span className="block text-amber-700">Adjusted: {r.detention_adjustment_reason}</span>}
                </div>
              )}
            </div>
          ) },
          { key: 'times', label: 'Reported / unloaded', className: 'whitespace-normal', render: (r: any) => (r.reporting_at || r.unloading_at ? (
            <div className="text-xs">
              <div>{r.reporting_at ? formatDateTime(r.reporting_at) : '—'}</div>
              <div>{r.unloading_at ? formatDateTime(r.unloading_at) : '—'}</div>
              {waitingHours(r.reporting_at, r.unloading_at) !== null && <div className="text-slate-500">{hoursText(waitingHours(r.reporting_at, r.unloading_at))}</div>}
            </div>
          ) : '—') },
          { key: 'freight_amount', label: 'Freight', type: 'money' }, { key: 'loading_charges', label: 'Loading', type: 'money' },
          { key: 'unloading_charges', label: 'Unloading', type: 'money' }, { key: 'other_charges', label: 'Other', type: 'money' },
          { key: 'detention_charges', label: 'Detention', type: 'money' }, { key: 'amount', label: 'Amount', type: 'money' },
        ]} rows={inv.lines} />
      </Card>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <Card title="Receipts against this invoice" bodyClassName="p-0">
          <DataTable empty="No payments yet" rowKey={(r) => r.payment_id} onRow={(r) => nav(`/payments/${r.payment_id}`)} columns={[
            { key: 'receipt_number', label: 'Receipt' }, { key: 'payment_date', label: 'Date', type: 'date' }, { key: 'mode', label: 'Mode' },
            { key: 'reference_no', label: 'Ref' }, { key: 'amount', label: 'Adjusted', type: 'money' },
            { key: 'status', label: 'Status', render: (r: any) => <Badge tone={statusTone(r.status)}>{r.status}</Badge> },
          ]} rows={inv.allocations} />
        </Card>
        <Card title="Credit / debit notes" bodyClassName="p-0">
          <DataTable empty="No notes" columns={[
            { key: 'note_number', label: 'Note' }, { key: 'note_type', label: 'Type' }, { key: 'note_date', label: 'Date', type: 'date' }, { key: 'reason', label: 'Reason' },
            { key: 'total', label: 'Total', type: 'money' }, { key: 'status', label: 'Status', render: (r: any) => <Badge tone={statusTone(r.status)}>{r.status}</Badge> },
            { key: 'pdf', label: '', render: (r: any) => <DocActions compact fileName={`${r.note_type}-note-${r.note_number}`} build={() => buildNotePdf({ ...r, invoice_number: inv.invoice_number, invoice_date: inv.invoice_date })} /> },
          ]} rows={inv.party_notes} />
        </Card>
      </div>

      <Card><DocumentsPanel link={{ invoice_id: inv.id }} defaultCategory="Invoice" /></Card>
      <HistoryPanel table="invoices" id={inv.id} />

      <ReasonDialog open={cancelOpen} title={`Cancel invoice ${inv.invoice_number}?`} confirmLabel="Cancel invoice" onClose={() => setCancelOpen(false)}
        message="The invoice stays in the register marked CANCELLED, and its LRs become available for billing again. Invoices with payments or notes must be settled first."
        onConfirm={async (reason) => { try { await post(`/invoices/${inv.id}/cancel`, { reason }); toast.success('Invoice cancelled'); setCancelOpen(false); refresh(); } catch (e) { toast.error(errorMessage(e)); } }} />
      <NoteModal open={!!noteOpen} type={noteOpen ?? 'credit'} partyId={inv.party_id} invoice={inv} onClose={() => setNoteOpen(null)} onSaved={refresh} />
    </div>
  );
}

export function NoteModal({ open, type, partyId, invoice, onClose, onSaved }: { open: boolean; type: 'credit' | 'debit'; partyId: string; invoice?: any; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ note_number: '', note_date: todayIST(), reason: '', taxable_value: '' });
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (open) setF({ note_number: '', note_date: todayIST(), reason: '', taxable_value: '' }); }, [open]);
  async function save() {
    if (!f.reason.trim() || !(Number(f.taxable_value) > 0)) return toast.error('Enter the reason and an amount');
    setBusy(true);
    try {
      const n = await post('/notes', { ...f, note_type: type, party_id: partyId, invoice_id: invoice?.id, taxable_value: Number(f.taxable_value) });
      toast.success(`${type === 'credit' ? 'Credit' : 'Debit'} note ${n.note_number} saved`);
      onSaved(); onClose();
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
  }
  return (
    <Modal open={open} onClose={onClose} title={`${type === 'credit' ? 'Credit' : 'Debit'} note${invoice ? ` against ${invoice.invoice_number}` : ''}`} size="md"
      footer={<><Button variant="outline" onClick={onClose}>Cancel</Button><Button loading={busy} onClick={save}>Save note</Button></>}>
      <p className="mb-3 text-sm text-slate-600">{type === 'credit' ? 'Reduces what the party owes (rate difference, shortage, discount).' : 'Increases what the party owes (extra charges, rate revision).'} GST is added at the invoice’s rates.</p>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Note number" hint="Blank = automatic"><Input value={f.note_number} onChange={(e) => setF({ ...f, note_number: e.target.value })} /></Field>
        <Field label="Date"><Input type="date" value={f.note_date} onChange={(e) => setF({ ...f, note_date: e.target.value })} /></Field>
        <Field label="Taxable amount ₹" required className="col-span-2"><Input inputMode="decimal" value={f.taxable_value} onChange={(e) => setF({ ...f, taxable_value: e.target.value })} /></Field>
        <Field label="Reason" required className="col-span-2"><Textarea value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></Field>
      </div>
    </Modal>
  );
}

export function NotesPage() {
  const qc = useQueryClient();
  const [type, setType] = useState('');
  const [cancel, setCancel] = useState<any>(null);
  const { data, isLoading } = useQuery({ queryKey: ['notes', type], queryFn: () => get<any[]>('/notes', { type }) });
  return (
    <div>
      <PageHeader title="Credit & debit notes" subtitle="Corrections to invoices after they are issued. Create them from the invoice page." />
      <Card bodyClassName="p-0">
        <div className="border-b border-slate-100 p-4"><Select className="w-48" value={type} onChange={(e) => setType(e.target.value)} aria-label="Type"><option value="">All notes</option><option value="credit">Credit notes</option><option value="debit">Debit notes</option></Select></div>
        {isLoading ? <div className="p-8"><Spinner /></div> : (
          <DataTable empty="No notes yet" columns={[
            { key: 'note_number', label: 'Note' }, { key: 'note_type', label: 'Type' }, { key: 'note_date', label: 'Date', type: 'date' }, { key: 'party_name', label: 'Party' },
            { key: 'invoice_number', label: 'Invoice', render: (r: any) => (r.invoice_id ? <Link className="text-navy-700 underline" to={`/billing/${r.invoice_id}`}>{r.invoice_number}</Link> : '—') },
            { key: 'reason', label: 'Reason' }, { key: 'total', label: 'Total', type: 'money' },
            { key: 'status', label: 'Status', render: (r: any) => <Badge tone={statusTone(r.status)}>{r.status}</Badge> },
            { key: 'act', label: '', render: (r: any) => <div className="flex gap-1">
              <DocActions compact fileName={`${r.note_type}-note-${r.note_number}`} build={() => buildNotePdf(r)} />
              {r.status === 'active' && <Button size="sm" variant="ghost" className="text-red-600" onClick={() => setCancel(r)}>Cancel</Button>}
            </div> },
          ]} rows={data ?? []} />
        )}
      </Card>
      <ReasonDialog open={!!cancel} title={`Cancel note ${cancel?.note_number}?`} confirmLabel="Cancel note" onClose={() => setCancel(null)} message="The note stays in history marked cancelled; the invoice balance is restored."
        onConfirm={async (reason) => { try { await post(`/notes/${cancel.id}/cancel`, { reason }); toast.success('Note cancelled'); setCancel(null); qc.invalidateQueries({ queryKey: ['notes'] }); } catch (e) { toast.error(errorMessage(e)); } }} />
    </div>
  );
}
