import { useEffect, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import clsx from 'clsx';
import { ImageUp, Trash2 } from 'lucide-react';
import { errorMessage, put, uploadFile } from '@/lib/api';
import { useCompanySettings, useDocumentSequences, useImage } from '@/lib/settings';
import { GSTIN_RE, STATES, stateByName } from '@/lib/india';
import type { CompanySettings, DocumentSequence } from '@/lib/types';
import { Badge, Button, Card, Field, Input, PageHeader, Select, Spinner, Textarea } from '@/components/ui';
import { MasterPage } from '@/features/masters/MasterPage';
import { expenseCategoryConfig } from '@/features/materials/materialConfig';
import { computeDetention, detentionRules, hoursText } from '@shared/detention';

type Tab = 'company' | 'bank' | 'documents' | 'detention' | 'numbering' | 'general' | 'categories';
const TABS: { id: Tab; label: string }[] = [
  { id: 'company', label: 'Company' }, { id: 'bank', label: 'Bank & GST' }, { id: 'documents', label: 'LR, invoice & PDF' }, { id: 'detention', label: 'Detention' },
  { id: 'numbering', label: 'Numbering' }, { id: 'general', label: 'Year, documents & alerts' }, { id: 'categories', label: 'Expense categories' },
];

export function Settings() {
  const [tab, setTab] = useState<Tab>('company');
  const { data: settings, isLoading } = useCompanySettings();
  return (
    <div>
      <PageHeader title="Settings" subtitle="Used on every new LR, invoice and PDF. Documents already made keep the details they were made with." />
      <div className="mb-4 flex gap-1 overflow-x-auto rounded-xl bg-white p-1 shadow-sm ring-1 ring-slate-200">
        {TABS.map((t) => (
          <button key={t.id} onClick={() => setTab(t.id)}
            className={clsx('whitespace-nowrap rounded-lg px-4 py-2 text-sm font-medium transition', tab === t.id ? 'bg-navy-800 text-white' : 'text-slate-600 hover:bg-slate-100')}>{t.label}</button>
        ))}
      </div>
      {tab === 'categories' ? <MasterPage config={expenseCategoryConfig} /> : isLoading || !settings ? <Spinner /> : (
        <>
          {tab === 'company' && <CompanyTab s={settings} />}
          {tab === 'bank' && <BankTab s={settings} />}
          {tab === 'documents' && <DocumentsTab s={settings} />}
          {tab === 'detention' && <DetentionTab s={settings} />}
          {tab === 'numbering' && <NumberingTab />}
          {tab === 'general' && <GeneralTab s={settings} />}
        </>
      )}
    </div>
  );
}

function useSettingsForm(s: CompanySettings) {
  const [form, setForm] = useState<CompanySettings>(s);
  const [saving, setSaving] = useState(false);
  const qc = useQueryClient();
  useEffect(() => setForm(s), [s]);
  const bind = (k: keyof CompanySettings) => ({
    value: (form[k] ?? '') as string,
    onChange: (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value })),
  });
  async function save(keys: (keyof CompanySettings)[], override: Partial<CompanySettings> = {}) {
    setSaving(true);
    try {
      await put('/settings', Object.fromEntries(keys.map((k) => [k, k in override ? override[k] : form[k]])));
      toast.success('Settings saved');
      qc.invalidateQueries({ queryKey: ['settings'] });
    } catch (e) { toast.error(errorMessage(e)); } finally { setSaving(false); }
  }
  return { form, setForm, bind, save, saving };
}

const SaveBar = ({ onSave, saving }: { onSave: () => void; saving: boolean }) => (
  <div className="mt-5 flex justify-end border-t border-slate-100 pt-4"><Button loading={saving} onClick={onSave}>Save changes</Button></div>
);
const Grid = ({ children }: { children: ReactNode }) => <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">{children}</div>;

function CompanyTab({ s }: { s: CompanySettings }) {
  const { form, setForm, bind, save, saving } = useSettingsForm(s);
  const gstinBad = !!form.gstin && !GSTIN_RE.test(form.gstin.toUpperCase());
  const keys: (keyof CompanySettings)[] = ['company_name', 'header_blessing', 'address_line1', 'address_line2', 'city', 'tehsil', 'district', 'state', 'state_code', 'pin_code', 'gstin', 'pan', 'phones', 'email', 'website'];
  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
      <Card title="Company details" className="lg:col-span-2">
        <Grid>
          <Field label="Company name" required className="sm:col-span-2"><Input {...bind('company_name')} /></Field>
          <Field label="Blessing line (top of invoice)" className="sm:col-span-2"><Input {...bind('header_blessing')} /></Field>
          <Field label="Address line 1" className="sm:col-span-2"><Input {...bind('address_line1')} /></Field>
          <Field label="Address line 2" className="sm:col-span-2"><Input {...bind('address_line2')} /></Field>
          <Field label="City / Village"><Input {...bind('city')} /></Field>
          <Field label="Tehsil"><Input {...bind('tehsil')} /></Field>
          <Field label="District"><Input {...bind('district')} /></Field>
          <Field label="State">
            <Select value={form.state ?? ''} onChange={(e) => setForm((f) => ({ ...f, state: e.target.value, state_code: stateByName(e.target.value)?.code ?? f.state_code }))}>
              <option value="">—</option>{STATES.map((st) => <option key={st.code} value={st.name}>{st.code} · {st.name}</option>)}
            </Select>
          </Field>
          <Field label="State code" hint="Decides CGST+SGST vs IGST on invoices"><Input {...bind('state_code')} /></Field>
          <Field label="PIN code"><Input {...bind('pin_code')} /></Field>
          <Field label="GSTIN" error={gstinBad ? 'Invalid GSTIN format' : undefined}><Input className="uppercase" {...bind('gstin')} /></Field>
          <Field label="PAN"><Input className="uppercase" {...bind('pan')} /></Field>
          <Field label="Contact numbers"><Input {...bind('phones')} /></Field>
          <Field label="Email"><Input type="email" {...bind('email')} /></Field>
          <Field label="Website"><Input {...bind('website')} /></Field>
        </Grid>
        <SaveBar saving={saving} onSave={() => (gstinBad ? toast.error('Fix the GSTIN first') : save(keys))} />
      </Card>
      <div className="space-y-6">
        <ImageSetting title="Company logo" hint="PNG / JPG, square works best. Printed on LR & invoice PDFs." fileId={s.logo_file_id} column="logo_file_id" />
        <ImageSetting title="Authorised signature / stamp" hint="Transparent PNG recommended. Printed in the “For <company name>” box." fileId={s.signature_file_id} column="signature_file_id" />
      </div>
    </div>
  );
}

function ImageSetting({ title, hint, fileId, column }: { title: string; hint: string; fileId: string | null; column: 'logo_file_id' | 'signature_file_id' }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const img = useImage(fileId);
  async function upload(file: File) {
    if (!/^image\/(png|jpeg|webp)$/.test(file.type)) return toast.error('Choose a PNG, JPG or WEBP image');
    setBusy(true);
    try {
      const f = await uploadFile(file);
      await put('/settings', { [column]: f.id });
      toast.success(`${title} updated`);
      qc.invalidateQueries({ queryKey: ['settings'] });
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
  }
  return (
    <Card title={title}>
      <div className="flex h-36 items-center justify-center rounded-lg border border-dashed border-slate-300 bg-slate-50">
        {img.data ? <img src={img.data} alt={title} className="max-h-32 max-w-full object-contain" /> : <span className="text-sm text-slate-400">{fileId ? 'Loading…' : 'Not uploaded'}</span>}
      </div>
      <p className="mt-2 text-xs text-slate-500">{hint}</p>
      <div className="mt-3 flex gap-2">
        <label className={clsx('inline-flex cursor-pointer items-center gap-2 rounded-lg bg-navy-50 px-3 py-2 text-sm font-medium text-navy-800 hover:bg-navy-100', busy && 'pointer-events-none opacity-50')}>
          <ImageUp className="h-4 w-4" /> {fileId ? 'Replace' : 'Upload'}
          <input type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) upload(f); e.target.value = ''; }} />
        </label>
        {fileId && <Button variant="ghost" loading={busy} icon={<Trash2 className="h-4 w-4" />} onClick={async () => { await put('/settings', { [column]: null }); qc.invalidateQueries({ queryKey: ['settings'] }); }}>Remove</Button>}
      </div>
    </Card>
  );
}

function BankTab({ s }: { s: CompanySettings }) {
  const { form, setForm, bind, save, saving } = useSettingsForm(s);
  const rate = (k: 'cgst_rate' | 'sgst_rate' | 'igst_rate') => ({ value: String(form[k]), onChange: (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value as unknown as number })) });
  return (
    <Card title="Bank details & default GST rates">
      <Grid>
        <Field label="Account holder name" hint="As registered with the bank"><Input {...bind('bank_account_holder')} /></Field>
        <Field label="Bank name"><Input {...bind('bank_name')} /></Field>
        <Field label="Branch"><Input {...bind('bank_branch')} /></Field>
        <Field label="Account number"><Input {...bind('bank_account_no')} /></Field>
        <Field label="IFSC"><Input className="uppercase" {...bind('bank_ifsc')} /></Field>
        <Field label="UPI ID (optional)" hint="Printed on invoices, e.g. name@bank"><Input {...bind('bank_upi_id')} /></Field>
        <Field label="Default SAC for freight" hint="9965 = goods transport services"><Input {...bind('default_sac_code')} /></Field>
        <Field label="CGST % (same state)"><Input inputMode="decimal" {...rate('cgst_rate')} /></Field>
        <Field label="SGST % (same state)"><Input inputMode="decimal" {...rate('sgst_rate')} /></Field>
        <Field label="IGST % (other state)"><Input inputMode="decimal" {...rate('igst_rate')} /></Field>
      </Grid>
      <p className="mt-4 rounded-lg bg-slate-50 p-3 text-xs text-slate-600">Bank details print in the BANK DETAILS box of every invoice (empty fields are left out). The GST rates here are only defaults: each invoice can use other rates, IGST, reverse charge or exempt. Confirm the right GST rate for your GTA service with your CA.</p>
      <SaveBar saving={saving} onSave={() => save(['bank_account_holder', 'bank_name', 'bank_branch', 'bank_account_no', 'bank_ifsc', 'bank_upi_id', 'default_sac_code', 'cgst_rate', 'sgst_rate', 'igst_rate'])} />
    </Card>
  );
}

function DocumentsTab({ s }: { s: CompanySettings }) {
  const { form, setForm, bind, save, saving } = useSettingsForm(s);
  const pdf = form.pdf_settings ?? {};
  const setPdf = (patch: Partial<CompanySettings['pdf_settings']>) => setForm((f) => ({ ...f, pdf_settings: { ...f.pdf_settings, ...patch } }));
  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
      <Card title="LR / bilty text">
        <div className="space-y-4">
          <Field label="Document title"><Input {...bind('lr_title')} /></Field>
          <Field label="Caution line"><Input {...bind('lr_caution_text')} /></Field>
          <Field label="Consignee declaration"><Textarea rows={3} {...bind('lr_declaration')} /></Field>
          <Field label="LR terms & conditions" hint="Printed under the signatures"><Textarea rows={4} {...bind('lr_terms')} /></Field>
        </div>
      </Card>
      <Card title="Defaults for new LRs">
        <Grid>
          <Field label="Type of pick up"><Input {...bind('default_pickup_type')} /></Field>
          <Field label="Type of delivery"><Input {...bind('default_delivery_type')} /></Field>
          <Field label="Payment status"><Select {...bind('default_payment_status')}>{['To Be Billed', 'Paid', 'Unpaid', 'Partially Paid', 'To Pay'].map((p) => <option key={p}>{p}</option>)}</Select></Field>
          <Field label="Weight unit"><Select {...bind('default_weight_unit')}><option value="KG">KG</option><option value="MT">MT</option></Select></Field>
        </Grid>
      </Card>
      <Card title="Invoice">
        <div className="space-y-4">
          <Field label="Invoice title"><Input {...bind('invoice_title')} /></Field>
          <Grid>
            <Field label="Due after (days)"><Input inputMode="numeric" value={String(form.invoice_due_days ?? 30)} onChange={(e) => setForm((f) => ({ ...f, invoice_due_days: e.target.value as unknown as number }))} /></Field>
            <Field label="Default payment terms"><Input {...bind('payment_terms')} placeholder="e.g. Payment within 30 days" /></Field>
          </Grid>
          <Field label="Terms & conditions (as on invoice 383)"><Textarea rows={4} {...bind('invoice_terms')} /></Field>
          <Field label="Declaration" hint="Printed above the signature on invoices"><Textarea rows={2} {...bind('invoice_declaration')} /></Field>
          <Field label="Authorised signatory" hint="Name / designation printed under the signature, e.g. Proprietor"><Input {...bind('authorised_signatory')} /></Field>
        </div>
      </Card>
      <Card title="PDF layout">
        <div className="space-y-4">
          <Field label="LR page" hint="Your Excel LR prints A4 landscape">
            <Select value={pdf.lr_orientation ?? 'landscape'} onChange={(e) => setPdf({ lr_orientation: e.target.value as 'landscape' | 'portrait' })}><option value="landscape">A4 Landscape</option><option value="portrait">A4 Portrait</option></Select>
          </Field>
          <Field label="LR copies" hint="One per line; each copy prints on its own page with this label">
            <Textarea rows={4} value={(pdf.lr_copies ?? []).join('\n')} onChange={(e) => setPdf({ lr_copies: e.target.value.split('\n') })} />
          </Field>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={pdf.show_logo ?? true} onChange={(e) => setPdf({ show_logo: e.target.checked })} /> Show logo on PDFs</label>
        </div>
      </Card>
      <div className="lg:col-span-2">
        <SaveBar saving={saving} onSave={() => save(['lr_title', 'lr_caution_text', 'lr_declaration', 'lr_terms', 'invoice_title', 'invoice_due_days', 'payment_terms', 'invoice_terms', 'invoice_declaration', 'authorised_signatory',
          'default_pickup_type', 'default_delivery_type', 'default_payment_status', 'default_weight_unit', 'pdf_settings'],
          { pdf_settings: { ...pdf, lr_copies: (pdf.lr_copies ?? []).map((c) => c.trim()).filter(Boolean) } })} />
      </div>
    </div>
  );
}

function DetentionTab({ s }: { s: CompanySettings }) {
  const { form, setForm, save, saving } = useSettingsForm(s);
  const num = (k: keyof CompanySettings) => ({ value: String(form[k] ?? ''), inputMode: 'decimal' as const, onChange: (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value })) });
  const rules = detentionRules(form as unknown as Record<string, unknown>);
  // worked example: reported 10 Nov 10:00, unloaded 12 Nov 16:00 (54 hours)
  const ex = computeDetention('2026-11-10T04:30:00.000Z', '2026-11-12T10:30:00.000Z', rules);
  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
      <Card title="Detention rules (waiting at the unloading point)">
        <Grid>
          <Field label="Free waiting time (hours)" hint="No charge within this time"><Input {...num('detention_free_hours')} /></Field>
          <Field label="Grace period (hours)" hint="If the wait exceeds free time by no more than this, nothing is charged"><Input {...num('detention_grace_hours')} /></Field>
          <Field label="Minimum chargeable (hours)" hint="Smallest detention that is billed once it applies"><Input {...num('detention_min_hours')} /></Field>
          <Field label="Charge per">
            <Select value={form.detention_basis ?? 'day'} onChange={(e) => setForm((f) => ({ ...f, detention_basis: e.target.value as 'hour' | 'day' }))}>
              <option value="day">Day (part day counts as a day)</option>
              <option value="hour">Hour (part hour counts as an hour)</option>
            </Select>
          </Field>
          <Field label="Rate per day (₹)"><Input {...num('detention_rate_per_day')} /></Field>
          <Field label="Rate per hour (₹)"><Input {...num('detention_rate_per_hour')} /></Field>
        </Grid>
        <SaveBar saving={saving} onSave={() => save(['detention_free_hours', 'detention_grace_hours', 'detention_min_hours', 'detention_basis', 'detention_rate_per_day', 'detention_rate_per_hour'])} />
      </Card>
      <Card title="How it is calculated">
        <ol className="list-decimal space-y-1.5 pl-5 text-sm text-slate-700">
          <li>Total waiting = unloading date/time − reporting date/time (entered per LR on the invoice).</li>
          <li>Chargeable = waiting beyond the free time, rounded up to whole hours.</li>
          <li>Within the grace period nothing is charged; below the minimum, the minimum is charged.</li>
          <li>Per day: chargeable hours ÷ 24, rounded up × daily rate. Per hour: hours × hourly rate.</li>
          <li>Detention is <strong>never added automatically</strong>. On the invoice you review the calculation and click “Add detention line”. You may change the amount, with a reason that is kept on record.</li>
        </ol>
        {ex && (
          <div className="mt-4 rounded-lg bg-slate-50 p-3 text-sm">
            <p className="font-medium text-slate-800">Example with these rules</p>
            <p className="mt-1 text-slate-600">Reported 10-11 10:00, unloaded 12-11 16:00 → waiting {hoursText(ex.total_hours)}, free {hoursText(ex.free_hours)},
              chargeable {ex.chargeable_hours} h → {ex.units} {ex.basis === 'day' ? 'day(s)' : 'hour(s)'} × ₹{ex.rate} = <strong>₹{ex.amount}</strong></p>
          </div>
        )}
      </Card>
    </div>
  );
}

function GeneralTab({ s }: { s: CompanySettings }) {
  const { form, setForm, save, saving } = useSettingsForm(s);
  const num = (k: keyof CompanySettings) => ({ value: String(form[k] ?? ''), onChange: (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value })) });
  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  return (
    <Card title="Financial year, formats, documents & alerts">
      <Grid>
        <Field label="Financial year starts in" hint="Used by “This financial year” filters">
          <Select value={String(form.fy_start_month)} onChange={(e) => setForm((f) => ({ ...f, fy_start_month: Number(e.target.value) }))}>{MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}</Select>
        </Field>
        <Field label="Currency & date format" hint="Fixed for Indian business use"><Input disabled value={`${form.currency} (₹1,23,456.00) · ${form.date_format}`} /></Field>
        <Field label="Maximum document size (MB)" hint="1–10 MB. Keep ≤ 4 MB if you host online on Vercel."><Input inputMode="numeric" {...num('doc_max_mb')} /></Field>
        <Field label="Allowed file types" hint="Comma separated; only pdf, jpg, jpeg, png, webp are supported"><Input {...num('doc_allowed_types')} /></Field>
        <Field label="Warn about expiries this many days ahead"><Input inputMode="numeric" {...num('alert_expiry_days')} /></Field>
        <Field label="Warn about draft LRs older than (days)"><Input inputMode="numeric" {...num('draft_alert_days')} /></Field>
      </Grid>
      <SaveBar saving={saving} onSave={() => save(['fy_start_month', 'doc_max_mb', 'doc_allowed_types', 'alert_expiry_days', 'draft_alert_days'])} />
    </Card>
  );
}

const SEQ_LABEL: Record<string, string> = { lr: 'LR / GR number', invoice: 'Invoice number', trip: 'Trip number', payment: 'Payment receipt', credit_note: 'Credit note', debit_note: 'Debit note', vendor_payment: 'Vendor payment' };

function NumberingTab() {
  const { data, isLoading } = useDocumentSequences();
  if (isLoading || !data) return <Spinner />;
  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
      {data.map((s) => <SequenceCard key={s.id} seq={s} />)}
    </div>
  );
}

function SequenceCard({ seq }: { seq: DocumentSequence & { next_suggestion: string } }) {
  const qc = useQueryClient();
  const [f, setF] = useState(seq);
  const [saving, setSaving] = useState(false);
  useEffect(() => setF(seq), [seq]);
  async function save() {
    setSaving(true);
    try {
      await put(`/settings/sequences/${seq.doc_type}`, { mode: f.mode, prefix: f.prefix, suffix: f.suffix, next_number: Number(f.next_number), padding: Number(f.padding) || 0 });
      toast.success(`${SEQ_LABEL[seq.doc_type]} numbering saved`);
      qc.invalidateQueries({ queryKey: ['sequences'] });
    } catch (e) { toast.error(errorMessage(e)); } finally { setSaving(false); }
  }
  const showMode = seq.doc_type === 'lr' || seq.doc_type === 'invoice';
  return (
    <Card title={SEQ_LABEL[seq.doc_type] ?? seq.doc_type} actions={<Badge tone="navy">Next: {seq.next_suggestion}</Badge>}>
      <Grid>
        {showMode && (
          <Field label="Numbering" className="sm:col-span-2">
            <Select value={f.mode} onChange={(e) => setF({ ...f, mode: e.target.value as DocumentSequence['mode'] })}>
              <option value="manual">Manual: I type the number (next number only suggested)</option>
              <option value="auto">Automatic: filled in for me if left blank</option>
            </Select>
          </Field>
        )}
        <Field label="Prefix" hint="e.g. ABC/ or 2026-27/"><Input value={f.prefix} onChange={(e) => setF({ ...f, prefix: e.target.value })} /></Field>
        <Field label="Suffix"><Input value={f.suffix} onChange={(e) => setF({ ...f, suffix: e.target.value })} /></Field>
        <Field label="Start from" hint="If higher numbers already exist, numbering continues after the highest one"><Input inputMode="numeric" value={String(f.next_number)} onChange={(e) => setF({ ...f, next_number: e.target.value as unknown as number })} /></Field>
        <Field label="Zero padding" hint="4 → 0436"><Input inputMode="numeric" value={String(f.padding)} onChange={(e) => setF({ ...f, padding: e.target.value as unknown as number })} /></Field>
      </Grid>
      <div className="mt-4 flex justify-end"><Button loading={saving} onClick={save}>Save</Button></div>
    </Card>
  );
}
