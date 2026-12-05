import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import clsx from 'clsx';
import { AlertTriangle, Calculator, CheckCircle2, ChevronDown, Lock, Plus, Save, Trash2 } from 'lucide-react';
import { ApiError, errorMessage, get, post, put } from '@/lib/api';
import { useCompanySettings } from '@/lib/settings';
import { formatINR, formatNumber, todayIST } from '@/lib/format';
import { formatVehicleNo } from '@/lib/india';
import type { Party, PartyAddress } from '@/lib/types';
import { Badge, Button, Card, Field, Input, PageHeader, Select, Spinner, Textarea } from '@/components/ui';
import { DriverPicker, MaterialInput, PartyPicker, StationInput, VehicleInput } from '@/components/pickers';
import { PACKING_METHODS, UNITS } from '@/features/materials/materialConfig';

type S = Record<string, string>;
interface MatRow { material_id: string; description: string; hsn_code: string; packages: string; packing_method: string; goods_value: string; invoice_no: string; quantity: string; unit: string }
interface DocRow { doc_type: string; doc_number: string; doc_date: string; details: string }
interface SigRow { role: 'consignor' | 'consignee' | 'driver' | 'transporter'; signer_name: string; designation_contact: string }

const emptyMat = (): MatRow => ({ material_id: '', description: '', hsn_code: '', packages: '', packing_method: '', goods_value: '', invoice_no: '', quantity: '', unit: '' });
const SIG_ROLES: SigRow['role'][] = ['consignor', 'consignee', 'driver', 'transporter'];
export const PAYMENT_STATUSES = ['To Be Billed', 'Paid', 'Unpaid', 'Partially Paid', 'To Pay'];
const WEIGHTS: [string, string][] = [
  ['actual_loading_weight', 'Actual weight (at loading)'], ['net_weight', 'Net weight'], ['gross_weight', 'Gross weight'],
  ['charged_weight', 'Charged weight'], ['min_guarantee_weight', 'Minimum guarantee weight'], ['actual_unloading_weight', 'Actual unloading weight'],
];
const PAID_BY = ['Consignor', 'Consignee', 'Transporter', 'Billing party', 'Not applicable'];

const str = (v: unknown) => (v === null || v === undefined ? '' : String(v));
const n = (v: string) => (v.trim() === '' ? 0 : Number(v));

function Section({ id, title, subtitle, children, open, onToggle, badge }: { id: string; title: string; subtitle?: string; children: ReactNode; open: boolean; onToggle: (id: string) => void; badge?: ReactNode }) {
  return (
    <section className="card" id={`sec-${id}`}>
      <button type="button" className="flex w-full items-center gap-3 px-4 py-3 text-left" onClick={() => onToggle(id)} aria-expanded={open}>
        <span className="flex h-6 w-6 items-center justify-center rounded-md bg-navy-800 text-xs font-bold text-white">{id}</span>
        <span className="flex-1">
          <span className="block text-sm font-semibold text-navy-900">{title}</span>
          {subtitle && <span className="block text-xs text-slate-500">{subtitle}</span>}
        </span>
        {badge}
        <ChevronDown className={clsx('h-4 w-4 text-slate-400 transition', open && 'rotate-180')} />
      </button>
      {open && <div className="border-t border-slate-100 p-4">{children}</div>}
    </section>
  );
}

const Grid = ({ children, cols = 4 }: { children: ReactNode; cols?: 2 | 3 | 4 }) => (
  <div className={clsx('grid grid-cols-1 gap-4 sm:grid-cols-2', cols === 3 && 'lg:grid-cols-3', cols === 4 && 'lg:grid-cols-4')}>{children}</div>
);

export function LrForm() {
  const { id } = useParams();
  const editing = !!id;
  const nav = useNavigate();
  const qc = useQueryClient();
  const settings = useCompanySettings();
  const seq = useQuery({ queryKey: ['sequences', 'lr', 'next'], queryFn: () => get<{ next: string; mode: string }>('/settings/sequences/lr/next'), enabled: !editing });
  const existing = useQuery({ queryKey: ['lr', id], queryFn: () => get<any>(`/lrs/${id}`), enabled: editing });

  const [lr, setLr] = useState<S>({});
  const [mats, setMats] = useState<MatRow[]>([emptyMat()]);
  const [docs, setDocs] = useState<DocRow[]>([]);
  const [sigs, setSigs] = useState<SigRow[]>(SIG_ROLES.map((role) => ({ role, signer_name: '', designation_contact: '' })));
  const [autoNumber, setAutoNumber] = useState(false);
  const [open, setOpen] = useState<Record<string, boolean>>({ A: true, B: true, C: true, D: true, E: true, F: false, G: true, H: false, I: false });
  const [errors, setErrors] = useState<Record<string, boolean>>({});
  const [dupNumber, setDupNumber] = useState(false);
  const [saving, setSaving] = useState<string | null>(null);
  const [addresses, setAddresses] = useState<Record<'consignor' | 'consignee', PartyAddress[]>>({ consignor: [], consignee: [] });
  const [ready, setReady] = useState(false);

  // ---------- initial values ----------
  useEffect(() => {
    if (editing || !settings.data || ready) return;
    const s = settings.data;
    const unit = s.default_weight_unit ?? 'KG';
    setLr({
      lr_date: todayIST(), pickup_type: s.default_pickup_type ?? '', delivery_type: s.default_delivery_type ?? '',
      payment_status: s.default_payment_status ?? 'To Be Billed', billing_party_type: 'consignor',
      ...Object.fromEntries(WEIGHTS.map(([k]) => [`${k}_unit`, unit])),
    });
    setReady(true);
  }, [settings.data, editing, ready]);

  useEffect(() => {
    if (seq.data && !editing) setAutoNumber(seq.data.mode === 'auto');
  }, [seq.data, editing]);

  useEffect(() => {
    if (!existing.data) return;
    const d = existing.data;
    const s: S = {};
    for (const [k, v] of Object.entries(d)) if (typeof v !== 'object' || v === null) s[k] = str(v);
    s.vehicle_number = formatVehicleNo(d.vehicle_number);
    s.reporting_at = d.reporting_at ? toLocalInput(d.reporting_at) : '';
    s.releasing_at = d.releasing_at ? toLocalInput(d.releasing_at) : '';
    setLr(s);
    setMats(d.materials.length ? d.materials.map((m: any) => Object.fromEntries(Object.keys(emptyMat()).map((k) => [k, str(m[k])])) as unknown as MatRow) : [emptyMat()]);
    setDocs(d.documents.map((x: any) => ({ doc_type: str(x.doc_type), doc_number: str(x.doc_number), doc_date: str(x.doc_date), details: str(x.details) })));
    setSigs(SIG_ROLES.map((role) => { const x = d.signatures.find((y: any) => y.role === role); return { role, signer_name: str(x?.signer_name), designation_contact: str(x?.designation_contact) }; }));
    setOpen((o) => ({ ...o, F: true, H: true, I: true }));
    setReady(true);
  }, [existing.data]);

  const billed: boolean = !!existing.data?.billed;
  const status: string = existing.data?.status ?? 'new';
  const set = (k: string, v: string) => { setLr((p) => ({ ...p, [k]: v })); setErrors((e) => ({ ...e, [k]: false })); };
  const toggle = (k: string) => setOpen((o) => ({ ...o, [k]: !o[k] }));

  // ---------- duplicate GR number check ----------
  useEffect(() => {
    const num = lr.lr_number?.trim();
    if (!num) { setDupNumber(false); return; }
    const t = setTimeout(async () => {
      try { setDupNumber((await get<{ exists: boolean }>('/lrs/check-number', { number: num, exclude: id })).exists); } catch { /* ignore */ }
    }, 350);
    return () => clearTimeout(t);
  }, [lr.lr_number, id]);

  // ---------- party selection fills the snapshot (editable afterwards) ----------
  async function pickParty(side: 'consignor' | 'consignee' | 'billing_party', p: Party | null, text: string) {
    if (!p) { set(`${side}_name`, text); set(`${side}_id`, ''); return; }
    setLr((prev) => ({
      ...prev,
      [`${side}_id`]: p.id,
      [`${side}_name`]: p.name,
      [`${side}_address`]: side === 'billing_party' ? (p.billing_address || p.address || '') : [p.address, p.city, p.district, p.pin_code].filter(Boolean).join(', '),
      [`${side}_gstin`]: p.gstin ?? '',
      [`${side}_state`]: p.state ?? '',
      [`${side}_state_code`]: p.state_code ?? '',
      ...(side !== 'billing_party' ? { [`${side}_contact`]: p.mobile ?? '' } : {}),
    }));
    setErrors((e) => ({ ...e, [`${side}_name`]: false }));
    if (side !== 'billing_party') {
      const r = await get<{ rows: PartyAddress[] }>('/m/party_addresses', { party_id: p.id, status: 'all', pageSize: 50 }).catch(() => ({ rows: [] }));
      setAddresses((a) => ({ ...a, [side]: r.rows }));
      const def = r.rows.find((x) => x.is_default);
      if (def) applyAddress(side, def);
    }
  }
  function applyAddress(side: 'consignor' | 'consignee', a: PartyAddress) {
    setLr((prev) => ({
      ...prev,
      [`${side}_address`]: [a.address, a.city, a.district, a.pin_code].filter(Boolean).join(', '),
      ...(a.gstin ? { [`${side}_gstin`]: a.gstin, [`${side}_state_code`]: a.state_code ?? a.gstin.slice(0, 2) } : {}),
      ...(a.state ? { [`${side}_state`]: a.state } : {}),
      ...(a.mobile ? { [`${side}_contact`]: a.mobile } : {}),
    }));
  }

  // Billing party follows consignor/consignee choice
  const billingFrom = lr.billing_party_type;
  useEffect(() => {
    if (billingFrom === 'consignor' || billingFrom === 'consignee') {
      setLr((p) => ({
        ...p,
        billing_party_id: p[`${billingFrom}_id`] ?? '', billing_party_name: p[`${billingFrom}_name`] ?? '', billing_party_gstin: p[`${billingFrom}_gstin`] ?? '',
        billing_party_address: p[`${billingFrom}_address`] ?? '', billing_party_state: p[`${billingFrom}_state`] ?? '', billing_party_state_code: p[`${billingFrom}_state_code`] ?? '',
      }));
    }
  }, [billingFrom, lr.consignor_id, lr.consignee_id, lr.consignor_name, lr.consignee_name, lr.consignor_gstin, lr.consignee_gstin]);

  // ---------- amounts (database recomputes the same on save) ----------
  const total = useMemo(() => {
    const parts = ['freight_amount', 'loading_charges', 'unloading_charges', 'other_charges'].map((k) => lr[k] ?? '');
    if (parts.every((p) => p.trim() === '')) return null;
    return parts.reduce((s, p) => s + n(p), 0);
  }, [lr.freight_amount, lr.loading_charges, lr.unloading_charges, lr.other_charges]); // eslint-disable-line react-hooks/exhaustive-deps
  const balance = total === null ? null : total - n(lr.advance_amount ?? '');

  function calcFreight() {
    const w = n(lr.charged_weight ?? ''); const r = n(lr.rate_per_mt ?? '');
    if (!w || !r) return toast.error('Enter charged weight and rate per MT first');
    const mt = lr.charged_weight_unit === 'KG' ? w / 1000 : w;
    set('freight_amount', (Math.round(mt * r * 100) / 100).toString());
    toast.success(`Freight = ${formatNumber(mt)} MT × ${formatINR(r)}`);
  }

  // ---------- save ----------
  function validate(finalize: boolean): boolean {
    const e: Record<string, boolean> = {};
    if (!lr.lr_number?.trim() && !(autoNumber && !editing)) e.lr_number = true;
    if (!lr.lr_date) e.lr_date = true;
    for (const k of ['freight_amount', 'loading_charges', 'unloading_charges', 'other_charges', 'advance_amount', 'rate_per_mt', 'distance_km', 'transit_days', ...WEIGHTS.map((w) => w[0])]) {
      if (lr[k] && (Number.isNaN(Number(lr[k])) || Number(lr[k]) < 0)) e[k] = true;
    }
    if (finalize) {
      for (const k of ['vehicle_number', 'consignor_name', 'consignee_name', 'loading_station', 'delivery_station', 'billing_party_name']) if (!lr[k]?.trim()) e[k] = true;
      if (!mats.some((m) => m.description.trim())) e.materials = true;
    }
    setErrors(e);
    if (Object.keys(e).length) {
      setOpen((o) => ({ ...o, A: true, B: true, C: true, D: true, E: true, G: true }));
      toast.error(finalize ? 'Fill the highlighted fields to finalise (or save as draft)' : 'Please correct the highlighted fields');
      return false;
    }
    if (dupNumber) { toast.error('This GR / LR number is already used'); return false; }
    return true;
  }

  async function save(mode: 'draft' | 'final' | 'new') {
    const finalize = mode !== 'draft';
    if (!validate(finalize)) return;
    setSaving(mode);
    const payload = {
      lr: {
        ...Object.fromEntries(Object.entries(lr).filter(([k]) => !['id', 'status', 'created_at', 'updated_at', 'created_by', 'updated_by', 'total_amount', 'balance_amount', 'finalized_at', 'cancelled_at', 'cancelled_by', 'cancel_reason', 'trip_number', 'billed', 'duplicated_from', 'company_snapshot'].includes(k))),
        reporting_at: lr.reporting_at ? new Date(lr.reporting_at).toISOString() : '',
        releasing_at: lr.releasing_at ? new Date(lr.releasing_at).toISOString() : '',
      },
      materials: mats.filter((m) => m.description.trim()),
      documents: docs.filter((d) => d.doc_type.trim()),
      signatures: sigs,
      auto_number: autoNumber && !lr.lr_number?.trim(),
      finalize,
    };
    try {
      const saved = editing ? await put<any>(`/lrs/${id}`, payload) : await post<any>('/lrs', payload);
      qc.invalidateQueries({ queryKey: ['lrs'] });
      qc.invalidateQueries({ queryKey: ['lr', saved.id] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
      toast.success(`LR ${saved.lr_number} ${saved.status === 'final' ? 'saved & finalised' : 'saved as draft'}`);
      if (mode === 'new') {
        setReady(false); setLr({}); setMats([emptyMat()]); setDocs([]); setAddresses({ consignor: [], consignee: [] });
        setSigs(SIG_ROLES.map((role) => ({ role, signer_name: '', designation_contact: '' })));
        qc.invalidateQueries({ queryKey: ['sequences'] });
        if (editing) nav('/lr/new');
        window.scrollTo({ top: 0 });
      } else {
        nav(`/lr/${saved.id}`);
      }
    } catch (e) {
      if (e instanceof ApiError && e.details?.missing) toast.error(`To finalise, fill: ${e.details.missing.join(', ')}`);
      else toast.error(errorMessage(e));
    } finally {
      setSaving(null);
    }
  }

  if ((editing && existing.isLoading) || !ready) return <div className="flex justify-center p-10"><Spinner /></div>;
  if (existing.error) return <Card><p className="text-red-600">{errorMessage(existing.error)}</p></Card>;
  if (status === 'cancelled') return <Card><p className="text-sm">This LR is cancelled and cannot be edited.</p></Card>;

  const inp = (k: string, props: Record<string, unknown> = {}) => (
    <Input value={lr[k] ?? ''} invalid={errors[k]} onChange={(e) => set(k, e.target.value)} {...props} />
  );
  const money = (k: string, locked = false) => inp(k, { inputMode: 'decimal', placeholder: '0.00', disabled: locked && billed });
  const lockedBilling = billed;

  return (
    <div className="pb-24">
      <PageHeader
        title={editing ? `Edit LR ${existing.data?.lr_number ?? ''}` : 'Create new LR'}
        subtitle={editing ? `Status: ${status}. Every change is recorded in the change history.` : 'Bilty / consignment note. Fields marked * are needed to finalise; a draft can be saved anytime.'}
        actions={status !== 'new' && <Badge tone={status === 'final' ? 'green' : 'slate'}>{status}</Badge>}
      />
      {billed && (
        <div className="mb-4 flex gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
          <Lock className="mt-0.5 h-4 w-4 shrink-0" />
          This LR is billed on invoice {existing.data.invoices.find((i: any) => i.is_active)?.invoice_number}. Freight, weight, billing party and GR number are locked. Cancel the invoice to change them.
        </div>
      )}

      <div className="space-y-4">
        {/* A */}
        <Section id="A" title="LR basic details" subtitle="GR number, date, vehicle, route" open={open.A} onToggle={toggle}>
          <Grid>
            <Field label="GR / LR number" required error={dupNumber ? 'Already used. Choose another number' : errors.lr_number ? 'Required' : undefined}>
              <div className="flex gap-2">
                <Input value={lr.lr_number ?? ''} invalid={errors.lr_number || dupNumber} disabled={lockedBilling}
                  placeholder={autoNumber && !editing ? `Auto: ${seq.data?.next ?? ''}` : `e.g. ${seq.data?.next ?? '436'}`}
                  onChange={(e) => set('lr_number', e.target.value)} />
              </div>
              {!editing && (
                <label className="mt-1 flex items-center gap-1.5 text-xs text-slate-600">
                  <input type="checkbox" checked={autoNumber} onChange={(e) => setAutoNumber(e.target.checked)} /> Automatic number if left blank (next: {seq.data?.next})
                </label>
              )}
            </Field>
            <Field label="LR date" required>{inp('lr_date', { type: 'date' })}</Field>
            <Field label="C.N. number">{inp('cn_number')}</Field>
            <Field label="Reference no. (PO / DO / other)">{inp('reference_no')}</Field>
            <Field label="Vehicle number" required error={errors.vehicle_number ? 'Required to finalise' : undefined}>
              <VehicleInput value={lr.vehicle_number ?? ''} invalid={errors.vehicle_number}
                onChange={(v, t) => setLr((p) => ({ ...p, vehicle_number: t, vehicle_id: v?.id ?? '', vehicle_type: v?.vehicle_type ?? p.vehicle_type ?? '' }))} />
            </Field>
            <Field label="Driver">
              <DriverPicker value={lr.driver_name ?? ''} onChange={(d, t) => setLr((p) => ({ ...p, driver_name: t, driver_id: d?.id ?? '', driver_mobile: d?.mobile ?? p.driver_mobile ?? '', driver_licence: d?.licence_number ?? p.driver_licence ?? '' }))} />
            </Field>
            <Field label="Driver mobile">{inp('driver_mobile', { inputMode: 'tel' })}</Field>
            <Field label="Driver licence no.">{inp('driver_licence')}</Field>
            <Field label="From (loading station)" required error={errors.loading_station ? 'Required to finalise' : undefined}>
              <StationInput value={lr.loading_station ?? ''} invalid={errors.loading_station} placeholder="e.g. Udaipur"
                onChange={(s, t) => setLr((p) => ({ ...p, loading_station: t, from_station_id: s?.id ?? '' }))} />
            </Field>
            <Field label="To (delivery station)" required error={errors.delivery_station ? 'Required to finalise' : undefined}>
              <StationInput value={lr.delivery_station ?? ''} invalid={errors.delivery_station} placeholder="e.g. Hazira"
                onChange={(s, t) => setLr((p) => ({
                  ...p, delivery_station: t, to_station_id: s?.id ?? '',
                  distance_km: p.distance_km || str(s?.default_distance_km), transit_days: p.transit_days || str(s?.default_transit_days),
                }))} />
            </Field>
            <Field label="Distance (km)">{inp('distance_km', { inputMode: 'decimal' })}</Field>
            <Field label="Transit days">{inp('transit_days', { inputMode: 'numeric' })}</Field>
            <Field label="Type of pick up">{inp('pickup_type', { list: 'pickup-types' })}</Field>
            <Field label="Type of delivery">{inp('delivery_type', { list: 'pickup-types' })}</Field>
            <Field label="Load type">{inp('load_type', { list: 'load-types' })}</Field>
            <Field label="Insurance policy no.">{inp('insurance_policy_no')}</Field>
            <Field label="Payment status">
              <Select value={lr.payment_status ?? ''} onChange={(e) => set('payment_status', e.target.value)}>
                {PAYMENT_STATUSES.map((p) => <option key={p}>{p}</option>)}
              </Select>
            </Field>
          </Grid>
          <datalist id="pickup-types"><option>Door to Door</option><option>Godown to Godown</option><option>Door to Godown</option><option>Godown to Door</option><option>Plant to Plant</option></datalist>
          <datalist id="load-types"><option>FTL</option><option>Part load</option><option>ODC</option><option>Container</option></datalist>
        </Section>

        {/* B & C */}
        {(['consignor', 'consignee'] as const).map((side, i) => (
          <Section key={side} id={i === 0 ? 'B' : 'C'} title={side === 'consignor' ? 'Consignor (sender)' : 'Consignee (receiver)'} subtitle="Pick from Party Master or add new. Address can be edited for this LR only" open={open[i === 0 ? 'B' : 'C']} onToggle={toggle}>
            <Grid cols={3}>
              <Field label={`${side === 'consignor' ? 'Consignor' : 'Consignee'} name`} required error={errors[`${side}_name`] ? 'Required to finalise' : undefined} className="lg:col-span-2">
                <PartyPicker value={lr[`${side}_name`] ?? ''} type={side} invalid={errors[`${side}_name`]} onChange={(p, t) => pickParty(side, p, t)} />
              </Field>
              <Field label="Use another address of this party">
                <Select value="" disabled={!addresses[side].length} onChange={(e) => { const a = addresses[side].find((x) => x.id === e.target.value); if (a) applyAddress(side, a); }}>
                  <option value="">{addresses[side].length ? 'Choose address…' : 'No other addresses'}</option>
                  {addresses[side].map((a) => <option key={a.id} value={a.id}>{a.label}{a.gstin ? ` (${a.gstin})` : ''}</option>)}
                </Select>
              </Field>
              <Field label="Address" className="sm:col-span-2 lg:col-span-3"><Textarea value={lr[`${side}_address`] ?? ''} onChange={(e) => set(`${side}_address`, e.target.value)} /></Field>
              <Field label="GSTIN">{inp(`${side}_gstin`, { className: 'uppercase' })}</Field>
              <Field label="State">{inp(`${side}_state`)}</Field>
              <Field label="State code">{inp(`${side}_state_code`, { inputMode: 'numeric' })}</Field>
              <Field label="Contact number">{inp(`${side}_contact`, { inputMode: 'tel' })}</Field>
            </Grid>
          </Section>
        ))}

        <Card title="Billing party (who receives the invoice for this LR)">
          <div className="flex flex-wrap gap-4 text-sm">
            {(['consignor', 'consignee', 'other'] as const).map((b) => (
              <label key={b} className={clsx('flex items-center gap-2', lockedBilling && 'opacity-60')}>
                <input type="radio" name="billing" disabled={lockedBilling} checked={lr.billing_party_type === b} onChange={() => set('billing_party_type', b)} />
                {b === 'other' ? 'Another party' : b === 'consignor' ? 'Consignor' : 'Consignee'}
              </label>
            ))}
          </div>
          <div className="mt-3 grid grid-cols-1 gap-4 sm:grid-cols-2">
            {lr.billing_party_type === 'other' ? (
              <Field label="Billing party" required error={errors.billing_party_name ? 'Required to finalise' : undefined}>
                <PartyPicker value={lr.billing_party_name ?? ''} invalid={errors.billing_party_name} onChange={(p, t) => pickParty('billing_party', p, t)} />
              </Field>
            ) : (
              <div className="text-sm">
                <span className="text-slate-500">Billing to: </span>
                <strong>{lr.billing_party_name || '—'}</strong> {lr.billing_party_gstin && <span className="font-mono text-xs">({lr.billing_party_gstin})</span>}
                {errors.billing_party_name && <span className="ml-2 text-xs text-red-600">Select the {lr.billing_party_type} first</span>}
              </div>
            )}
            {!lr.billing_party_id && lr.billing_party_name && <p className="text-xs text-amber-700">This party is not in Party Master. Add it there to bill this LR.</p>}
          </div>
        </Card>

        {/* D */}
        <Section id="D" title="Material / goods details" subtitle="Add as many rows as needed" open={open.D} onToggle={toggle}
          badge={errors.materials ? <Badge tone="red">At least one row needed</Badge> : <Badge>{mats.filter((m) => m.description).length} row(s)</Badge>}>
          <div className="space-y-3">
            {mats.map((m, idx) => (
              <div key={idx} className="rounded-lg border border-slate-200 p-3">
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-xs font-bold text-navy-800">Sr. {idx + 1}</span>
                  <Button size="sm" variant="ghost" aria-label="Remove row" icon={<Trash2 className="h-4 w-4 text-red-500" />} disabled={mats.length === 1}
                    onClick={() => setMats((x) => x.filter((_, i) => i !== idx))} />
                </div>
                <div className="grid grid-cols-2 gap-3 md:grid-cols-4 lg:grid-cols-8">
                  <div className="col-span-2 md:col-span-4 lg:col-span-3">
                    <label className="label">Material description</label>
                    <MaterialInput value={m.description} onChange={(mt, t) => setMats((x) => x.map((r, i) => (i === idx ? {
                      ...r, description: t, material_id: mt?.id ?? '', hsn_code: mt?.hsn_code ?? r.hsn_code, packing_method: mt?.default_packing ?? r.packing_method, unit: mt?.default_unit ?? r.unit,
                    } : r)))} />
                  </div>
                  {([['hsn_code', 'HSN'], ['packages', 'No. of pkgs'], ['packing_method', 'Packing'], ['invoice_no', 'Invoice no.'], ['goods_value', 'Goods value ₹']] as const).map(([k, label]) => (
                    <div key={k}>
                      <label className="label">{label}</label>
                      <input className="input" list={k === 'packing_method' ? 'packing-list' : undefined} inputMode={k === 'packages' || k === 'goods_value' ? 'decimal' : undefined}
                        value={m[k]} onChange={(e) => setMats((x) => x.map((r, i) => (i === idx ? { ...r, [k]: e.target.value } : r)))} />
                    </div>
                  ))}
                  <div>
                    <label className="label">Quantity</label>
                    <input className="input" inputMode="decimal" value={m.quantity} onChange={(e) => setMats((x) => x.map((r, i) => (i === idx ? { ...r, quantity: e.target.value } : r)))} />
                  </div>
                  <div>
                    <label className="label">Unit</label>
                    <input className="input" list="unit-list" value={m.unit} onChange={(e) => setMats((x) => x.map((r, i) => (i === idx ? { ...r, unit: e.target.value } : r)))} />
                  </div>
                </div>
              </div>
            ))}
            <Button variant="secondary" icon={<Plus className="h-4 w-4" />} onClick={() => setMats((x) => [...x, emptyMat()])}>Add material row</Button>
            <datalist id="packing-list">{PACKING_METHODS.map((p) => <option key={p}>{p}</option>)}</datalist>
            <datalist id="unit-list">{UNITS.map((p) => <option key={p}>{p}</option>)}</datalist>
          </div>
        </Section>

        {/* E */}
        <Section id="E" title="Weight details" subtitle="Every weight is entered by you, each with its own unit. Nothing is copied automatically." open={open.E} onToggle={toggle}>
          <Grid cols={3}>
            {WEIGHTS.map(([k, label]) => {
              const v = n(lr[k] ?? ''); const u = lr[`${k}_unit`] ?? 'KG';
              const lock = billed && k === 'charged_weight';
              return (
                <Field key={k} label={label} error={errors[k] ? 'Enter a valid number' : undefined}
                  hint={lr[k] ? (u === 'KG' ? `= ${formatNumber(v / 1000)} MT` : `= ${formatNumber(v * 1000)} KG`) : undefined}>
                  <div className="flex gap-2">
                    <Input value={lr[k] ?? ''} invalid={errors[k]} inputMode="decimal" disabled={lock} onChange={(e) => set(k, e.target.value)} />
                    <Select className="w-20" value={u} disabled={lock} onChange={(e) => set(`${k}_unit`, e.target.value)} aria-label={`${label} unit`}><option>KG</option><option>MT</option></Select>
                  </div>
                </Field>
              );
            })}
          </Grid>
        </Section>

        {/* F */}
        <Section id="F" title="Document details" subtitle="E-way bill, invoice and other documents (all entered manually)" open={open.F} onToggle={toggle}>
          <Grid>
            <Field label="E-way bill number">{inp('eway_bill_no')}</Field>
            <Field label="E-way bill date">{inp('eway_bill_date', { type: 'date' })}</Field>
            <Field label="E-way bill valid till">{inp('eway_bill_valid_upto', { type: 'date' })}</Field>
            <div />
            <Field label="Invoice number (consignor's)">{inp('invoice_no')}</Field>
            <Field label="Invoice date">{inp('invoice_date', { type: 'date' })}</Field>
          </Grid>
          <div className="mt-4 space-y-2">
            <p className="label">Additional documents</p>
            {docs.map((d, idx) => (
              <div key={idx} className="grid grid-cols-2 gap-2 md:grid-cols-5">
                <input className="input" placeholder="Type (e.g. Delivery Challan)" value={d.doc_type} onChange={(e) => setDocs((x) => x.map((r, i) => (i === idx ? { ...r, doc_type: e.target.value } : r)))} />
                <input className="input" placeholder="Number" value={d.doc_number} onChange={(e) => setDocs((x) => x.map((r, i) => (i === idx ? { ...r, doc_number: e.target.value } : r)))} />
                <input className="input" type="date" value={d.doc_date} onChange={(e) => setDocs((x) => x.map((r, i) => (i === idx ? { ...r, doc_date: e.target.value } : r)))} />
                <input className="input" placeholder="Details" value={d.details} onChange={(e) => setDocs((x) => x.map((r, i) => (i === idx ? { ...r, details: e.target.value } : r)))} />
                <Button variant="ghost" icon={<Trash2 className="h-4 w-4 text-red-500" />} onClick={() => setDocs((x) => x.filter((_, i) => i !== idx))}>Remove</Button>
              </div>
            ))}
            <Button size="sm" variant="secondary" icon={<Plus className="h-4 w-4" />} onClick={() => setDocs((x) => [...x, { doc_type: '', doc_number: '', doc_date: '', details: '' }])}>Add document</Button>
          </div>
        </Section>

        {/* G */}
        <Section id="G" title="Freight & charges" subtitle="Leave blank to print the payment status (e.g. “To Be Billed”) in the AMOUNT CHARGES box" open={open.G} onToggle={toggle}
          badge={total !== null ? <Badge tone="navy">Total {formatINR(total)}</Badge> : undefined}>
          <Grid>
            <Field label="Rate per MT (₹)">
              <div className="flex gap-2">
                {money('rate_per_mt', true)}
                <Button variant="outline" title="Freight = charged weight (MT) × rate" disabled={billed} icon={<Calculator className="h-4 w-4" />} onClick={calcFreight} aria-label="Calculate freight" />
              </div>
            </Field>
            <Field label="Freight amount (₹)" error={errors.freight_amount ? 'Invalid' : undefined}>{money('freight_amount', true)}</Field>
            <Field label="Loading charges (₹)">{money('loading_charges', true)}</Field>
            <Field label="Unloading charges (₹)">{money('unloading_charges', true)}</Field>
            <Field label="Other charges (₹)">{money('other_charges', true)}</Field>
            <Field label="Other charges description">{inp('other_charges_desc')}</Field>
            <Field label="Advance (₹)">{money('advance_amount')}</Field>
            <div className="rounded-lg bg-navy-50 p-3 text-sm">
              <div className="flex justify-between"><span>Total</span><strong>{total === null ? '—' : formatINR(total)}</strong></div>
              <div className="flex justify-between"><span>Balance</span><strong>{balance === null ? '—' : formatINR(balance)}</strong></div>
              {balance !== null && balance < 0 && <p className="mt-1 flex items-center gap-1 text-xs text-amber-700"><AlertTriangle className="h-3 w-3" /> Advance is more than total</p>}
            </div>
            <Field label="Payment mode">{inp('payment_mode', { list: 'pay-modes' })}</Field>
            <Field label="Freight paid by"><Select value={lr.freight_paid_by ?? ''} onChange={(e) => set('freight_paid_by', e.target.value)}><option value="">—</option>{PAID_BY.map((x) => <option key={x}>{x}</option>)}</Select></Field>
            <Field label="GST / service tax paid by"><Select value={lr.gst_paid_by ?? ''} onChange={(e) => set('gst_paid_by', e.target.value)}><option value="">—</option>{PAID_BY.map((x) => <option key={x}>{x}</option>)}</Select></Field>
            <Field label="Octroi paid by"><Select value={lr.octroi_paid_by ?? ''} onChange={(e) => set('octroi_paid_by', e.target.value)}><option value="">—</option>{PAID_BY.map((x) => <option key={x}>{x}</option>)}</Select></Field>
            <Field label="Text in AMOUNT CHARGES box (when no amount)" className="sm:col-span-2">{inp('amount_charges_text', { placeholder: lr.payment_status || 'To Be Billed' })}</Field>
          </Grid>
          <datalist id="pay-modes"><option>Cash</option><option>Bank Transfer</option><option>UPI</option><option>Cheque</option><option>To Be Billed</option></datalist>
        </Section>

        {/* H */}
        <Section id="H" title="Insurance, GST & other details" subtitle="All optional" open={open.H} onToggle={toggle}>
          <Grid>
            <Field label="Transit insurance by">{inp('transit_insurance_by', { list: 'paid-by' })}</Field>
            <Field label="Insurance company">{inp('insurance_company')}</Field>
            <Field label="Policy date">{inp('policy_date', { type: 'date' })}</Field>
            <Field label="GST / GTA applicability">{inp('gst_applicability', { list: 'gta-list' })}</Field>
            <Field label="Exempt status">{inp('exempt_status')}</Field>
            <Field label="Loading detention">{inp('loading_detention')}</Field>
            <Field label="Reporting date / time">{inp('reporting_at', { type: 'datetime-local' })}</Field>
            <Field label="Releasing date / time">{inp('releasing_at', { type: 'datetime-local' })}</Field>
            <Field label="Reason for detention" className="sm:col-span-2">{inp('detention_reason')}</Field>
            <Field label="Booked by">{inp('booked_by')}</Field>
            <Field label="Remarks / special instructions" className="sm:col-span-2 lg:col-span-4"><Textarea value={lr.remarks ?? ''} onChange={(e) => set('remarks', e.target.value)} /></Field>
          </Grid>
          <datalist id="paid-by">{PAID_BY.map((x) => <option key={x}>{x}</option>)}</datalist>
          <datalist id="gta-list"><option>GTA - Forward charge</option><option>GTA - Reverse charge (RCM)</option><option>Exempt</option><option>Not applicable</option></datalist>
        </Section>

        {/* I */}
        <Section id="I" title="Signatures" subtitle="Names printed under each signature box. Your stamp/signature image comes from Settings." open={open.I} onToggle={toggle}>
          <Grid>
            {sigs.map((s, idx) => (
              <div key={s.role} className="space-y-2 rounded-lg border border-slate-200 p-3">
                <p className="text-xs font-bold uppercase text-navy-800">{s.role === 'transporter' ? 'Transporter' : s.role}</p>
                <input className="input" placeholder="Name" value={s.signer_name} onChange={(e) => setSigs((x) => x.map((r, i) => (i === idx ? { ...r, signer_name: e.target.value } : r)))} />
                <input className="input" placeholder="Designation / contact" value={s.designation_contact} onChange={(e) => setSigs((x) => x.map((r, i) => (i === idx ? { ...r, designation_contact: e.target.value } : r)))} />
              </div>
            ))}
          </Grid>
        </Section>
      </div>

      {/* sticky action bar */}
      <div className="fixed inset-x-0 bottom-0 z-20 border-t border-slate-200 bg-white/95 px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur lg:left-64">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-end gap-2">
          {total !== null && <span className="mr-auto hidden text-sm text-slate-600 sm:block">Total {formatINR(total)} · Balance {formatINR(balance)}</span>}
          <Button variant="outline" onClick={() => nav(-1)}>Cancel</Button>
          {status !== 'final' && <Button variant="secondary" loading={saving === 'draft'} icon={<Save className="h-4 w-4" />} onClick={() => save('draft')}>Save draft</Button>}
          <Button variant="secondary" loading={saving === 'new'} onClick={() => save('new')}>{status === 'final' ? 'Save & new LR' : 'Finalise & new LR'}</Button>
          <Button loading={saving === 'final'} icon={<CheckCircle2 className="h-4 w-4" />} onClick={() => save('final')}>{status === 'final' ? 'Save changes' : 'Save & finalise'}</Button>
        </div>
      </div>
    </div>
  );
}

function toLocalInput(iso: string) {
  const d = new Date(iso);
  const p = (x: number) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}
