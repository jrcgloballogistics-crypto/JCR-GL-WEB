import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Ban, CheckCircle2, Copy, Pencil, Trash2 } from 'lucide-react';
import { del, errorMessage, get, post } from '@/lib/api';
import { useCompanySettings } from '@/lib/settings';
import { formatDate, formatDateTime, formatINR, formatNumber, vehicleFmt, weight } from '@/lib/format';
import { hoursText, waitingHours } from '@shared/detention';
import { Badge, Button, Card, ConfirmDialog, Field, Input, Modal, PageHeader, Spinner } from '@/components/ui';
import { DocActions, KeyVal, ReasonDialog, statusTone } from '@/components/common';
import { HistoryPanel } from '@/components/HistoryPanel';
import { DocumentsPanel } from '@/features/documents/DocumentsPanel';
import { buildLrPdf, lrShareMessage } from './lrPdf';

export function LrView() {
  const { id } = useParams();
  const nav = useNavigate();
  const qc = useQueryClient();
  const settings = useCompanySettings();
  const { data: lr, isLoading, error } = useQuery({ queryKey: ['lr', id], queryFn: () => get<any>(`/lrs/${id}`) });
  const [copies, setCopies] = useState<string[] | null>(null);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [dupOpen, setDupOpen] = useState(false);
  const [dupNumber, setDupNumber] = useState('');
  const [busy, setBusy] = useState(false);

  if (isLoading) return <div className="flex justify-center p-10"><Spinner /></div>;
  if (error || !lr) return <Card><p className="text-red-600">{errorMessage(error)}</p></Card>;

  const allCopies: string[] = lr.company_snapshot?.pdf_settings?.lr_copies ?? settings.data?.pdf_settings?.lr_copies ?? ['Consignor Copy'];
  const chosen = copies ?? allCopies;
  const refresh = () => { qc.invalidateQueries({ queryKey: ['lr', id] }); qc.invalidateQueries({ queryKey: ['lrs'] }); qc.invalidateQueries({ queryKey: ['dashboard'] }); };
  const activeInvoice = lr.invoices.find((i: any) => i.is_active);

  async function action(fn: () => Promise<unknown>, msg: string) {
    setBusy(true);
    try { await fn(); toast.success(msg); refresh(); } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
  }

  return (
    <div className="space-y-5">
      <PageHeader
        title={`LR / GR No. ${lr.lr_number}`}
        subtitle={`${formatDate(lr.lr_date)} · ${vehicleFmt(lr.vehicle_number) || 'no vehicle'} · ${lr.loading_station ?? ''} → ${lr.delivery_station ?? ''}`}
        actions={<>
          <Badge tone={statusTone(lr.status)}>{lr.status}</Badge>
          {activeInvoice && <Link to={`/billing/${activeInvoice.id}`}><Badge tone="navy">Billed: {activeInvoice.invoice_number}</Badge></Link>}
        </>}
      />

      {lr.status === 'cancelled' && (
        <Card><p className="text-sm text-red-700"><strong>Cancelled</strong> on {formatDateTime(lr.cancelled_at)}: {lr.cancel_reason}. Kept in history; cannot be billed.</p></Card>
      )}

      <Card title="Document" actions={<div className="flex flex-wrap gap-2">
        {lr.status !== 'cancelled' && <Button variant="outline" icon={<Pencil className="h-4 w-4" />} onClick={() => nav(`/lr/${lr.id}/edit`)}>Edit</Button>}
        {lr.status === 'draft' && <Button icon={<CheckCircle2 className="h-4 w-4" />} loading={busy} onClick={() => action(() => post(`/lrs/${lr.id}/finalize`), 'LR finalised')}>Finalise</Button>}
        <Button variant="outline" icon={<Copy className="h-4 w-4" />} onClick={() => { setDupNumber(''); setDupOpen(true); }}>Duplicate</Button>
        {lr.status !== 'cancelled' && !activeInvoice && <Button variant="outline" className="text-red-600" icon={<Ban className="h-4 w-4" />} onClick={() => setCancelOpen(true)}>Cancel LR</Button>}
        {lr.status === 'draft' && <Button variant="ghost" className="text-red-600" icon={<Trash2 className="h-4 w-4" />} onClick={() => setDeleteOpen(true)}>Delete draft</Button>}
      </div>}>
        <div className="mb-3 flex flex-wrap items-center gap-3 text-sm">
          <span className="text-slate-500">Copies to print:</span>
          {allCopies.map((c) => (
            <label key={c} className="flex items-center gap-1.5">
              <input type="checkbox" checked={chosen.includes(c)} onChange={(e) => setCopies(e.target.checked ? [...chosen, c] : chosen.filter((x) => x !== c))} /> {c}
            </label>
          ))}
        </div>
        <DocActions
          fileName={`LR-${lr.lr_number}`}
          build={() => { if (!chosen.length) throw new Error('Select at least one copy'); return buildLrPdf(lr, allCopies.filter((c) => chosen.includes(c))); }}
          whatsapp={{ message: lrShareMessage(lr), phone: lr.consignee_contact || lr.consignor_contact }}
        />
      </Card>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        <Card title="Consignor"><p className="font-semibold">{lr.consignor_name}</p><p className="text-sm text-slate-600">{lr.consignor_address}</p><p className="text-xs">{lr.consignor_gstin}</p></Card>
        <Card title="Consignee"><p className="font-semibold">{lr.consignee_name}</p><p className="text-sm text-slate-600">{lr.consignee_address}</p><p className="text-xs">{lr.consignee_gstin}</p></Card>
        <Card title="Billing party"><p className="font-semibold">{lr.billing_party_name ?? '—'}</p><p className="text-xs">{lr.billing_party_gstin}</p><p className="mt-2 text-sm">Payment status: <strong>{lr.payment_status}</strong></p></Card>
      </div>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        <Card title="Weights">
          {[['Actual (loading)', 'actual_loading_weight'], ['Net', 'net_weight'], ['Gross', 'gross_weight'], ['Charged', 'charged_weight'], ['Min. guarantee', 'min_guarantee_weight'], ['Unloading', 'actual_unloading_weight']].map(([l, k]) => (
            <KeyVal key={k} label={l} value={weight(lr[k], lr[`${k}_unit`]) || '—'} strong={k === 'charged_weight'} />
          ))}
        </Card>
        <Card title="Freight & charges">
          <KeyVal label="Rate per MT" value={lr.rate_per_mt ? formatINR(lr.rate_per_mt) : '—'} />
          <KeyVal label="Freight" value={formatINR(lr.freight_amount)} />
          <KeyVal label="Loading / unloading" value={`${formatINR(lr.loading_charges)} / ${formatINR(lr.unloading_charges)}`} />
          <KeyVal label="Other" value={formatINR(lr.other_charges)} />
          <KeyVal label="Total" value={formatINR(lr.total_amount)} strong />
          <KeyVal label="Advance" value={formatINR(lr.advance_amount)} />
          <KeyVal label="Balance" value={formatINR(lr.balance_amount)} strong />
        </Card>
        <Card title="Documents & trip">
          <KeyVal label="E-way bill" value={lr.eway_bill_no ? `${lr.eway_bill_no}${lr.eway_bill_date ? ` (${formatDate(lr.eway_bill_date)})` : ''}` : '—'} />
          <KeyVal label="Invoice" value={lr.invoice_no ? `${lr.invoice_no}${lr.invoice_date ? ` (${formatDate(lr.invoice_date)})` : ''}` : '—'} />
          {lr.documents.map((d: any) => <KeyVal key={d.id} label={d.doc_type} value={d.doc_number ?? '—'} />)}
          <KeyVal label="Trip" value={lr.trip_id ? <Link className="text-navy-700 underline" to={`/trips/${lr.trip_id}`}>{lr.trip_number}</Link> : '—'} />
          <KeyVal label="Driver" value={[lr.driver_name, lr.driver_mobile].filter(Boolean).join(' · ') || '—'} />
          {(lr.unloading_reported_at || lr.unloaded_at) && <>
            <KeyVal label="Reported at destination" value={lr.unloading_reported_at ? formatDateTime(lr.unloading_reported_at) : '—'} />
            <KeyVal label="Unloading completed" value={lr.unloaded_at ? formatDateTime(lr.unloaded_at) : '—'} />
            <KeyVal label="Waiting time" value={hoursText(waitingHours(lr.unloading_reported_at, lr.unloaded_at))} />
            {Number(lr.detention_claimed) > 0 && <KeyVal label="Detention claimed" value={formatINR(lr.detention_claimed)} strong />}
          </>}
        </Card>
      </div>

      <Card title={`Materials (${lr.materials.length})`} bodyClassName="p-0">
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-100 text-sm">
            <thead className="bg-slate-50"><tr>{['Sr', 'Description', 'HSN', 'Pkgs', 'Packing', 'Invoice', 'Qty', 'Value'].map((h) => <th key={h} className="th">{h}</th>)}</tr></thead>
            <tbody className="divide-y divide-slate-100">
              {lr.materials.map((m: any) => (
                <tr key={m.id}><td className="td">{m.sr_no}</td><td className="td">{m.description}</td><td className="td">{m.hsn_code ?? ''}</td><td className="td">{formatNumber(m.packages)}</td>
                  <td className="td">{m.packing_method ?? ''}</td><td className="td">{m.invoice_no ?? ''}</td><td className="td">{[m.quantity, m.unit].filter(Boolean).join(' ')}</td><td className="td text-right">{formatINR(m.goods_value)}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      {lr.remarks && <Card title="Remarks"><p className="whitespace-pre-line text-sm">{lr.remarks}</p></Card>}

      <Card><DocumentsPanel link={{ lr_id: lr.id }} defaultCategory="LR document" /></Card>
      <HistoryPanel table="lrs" id={lr.id} />

      <ReasonDialog open={cancelOpen} title={`Cancel LR ${lr.lr_number}?`} confirmLabel="Cancel LR" onClose={() => setCancelOpen(false)}
        message="The LR stays in the register marked CANCELLED and can never be billed. This cannot be undone."
        onConfirm={async (reason) => { await action(() => post(`/lrs/${lr.id}/cancel`, { reason }), 'LR cancelled'); setCancelOpen(false); }} />
      <ConfirmDialog open={deleteOpen} danger title="Delete this draft?" confirmLabel="Delete draft" loading={busy} onClose={() => setDeleteOpen(false)}
        message="Drafts can be deleted because they were never issued. The deletion is recorded in the change log."
        onConfirm={async () => { setBusy(true); try { await del(`/lrs/${lr.id}`); toast.success('Draft deleted'); refresh(); nav('/lr'); } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); } }} />
      <Modal open={dupOpen} onClose={() => setDupOpen(false)} title="Duplicate LR" size="md"
        footer={<><Button variant="outline" onClick={() => setDupOpen(false)}>Cancel</Button><Button loading={busy} onClick={async () => {
          setBusy(true);
          try { const n = await post<any>(`/lrs/${lr.id}/duplicate`, { lr_number: dupNumber }); toast.success(`Draft LR ${n.lr_number} created`); nav(`/lr/${n.id}/edit`); }
          catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
        }}>Create draft copy</Button></>}>
        <p className="mb-3 text-sm text-slate-600">Creates a new <strong>draft</strong> with the same parties, route, materials and charges. Date is set to today; e-way bill, invoice numbers and actual weights are cleared.</p>
        <Field label="New GR / LR number" hint="Leave blank to use the next automatic number"><Input value={dupNumber} onChange={(e) => setDupNumber(e.target.value)} /></Field>
      </Modal>
    </div>
  );
}
