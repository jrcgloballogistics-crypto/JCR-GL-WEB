import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Clock, Plus, Save, Trash2 } from 'lucide-react';
import { errorMessage, get, post, put } from '@/lib/api';
import { useCompanySettings } from '@/lib/settings';
import { addDays, formatDate, formatINR, todayIST, vehicleFmt } from '@/lib/format';
import { amountInWords, computeTax, num, round2, taxTypeForStates, type TaxType } from '@shared/money';
import { computeDetention, detentionDescription, detentionRules, hoursText, type DetentionResult } from '@shared/detention';
import type { Party } from '@/lib/types';
import { Badge, Button, Card, Field, Input, PageHeader, Select, Spinner, Textarea } from '@/components/ui';
import { Combobox } from '@/components/Combobox';

interface Line {
  key: string; lr_id: string | null; lr_number: string; lr_date: string; vehicle_number: string; from_station: string; to_station: string;
  description: string; hsn_sac: string; material: string; charged_weight: string; weight_unit: string; rate: string;
  freight_amount: string; loading_charges: string; unloading_charges: string; other_charges: string;
  // reporting / unloading at the unloading point (date-time-local text)
  reporting_at: string; unloading_at: string;
  // detention claim line
  line_type: 'standard' | 'detention'; detention_lr_id: string | null; detention_charges: string; detention_adjustment_reason: string;
}
const s = (v: unknown) => (v === null || v === undefined ? '' : String(v));
let seq = 0;
const blankLine = (hsn: string): Omit<Line, 'key'> => ({
  lr_id: null, lr_number: '', lr_date: '', vehicle_number: '', from_station: '', to_station: '', description: '', hsn_sac: hsn, material: '', charged_weight: '', weight_unit: '',
  rate: '', freight_amount: '', loading_charges: '', unloading_charges: '', other_charges: '', reporting_at: '', unloading_at: '',
  line_type: 'standard', detention_lr_id: null, detention_charges: '', detention_adjustment_reason: '',
});
const freeLine = (hsn: string): Line => ({ key: `free-${++seq}`, ...blankLine(hsn) });

/** ISO date-time ↔ <input type="datetime-local"> value (the browser's local time, IST here). */
function toLocalInput(iso?: string | null) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const p = (x: number) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}
const toIso = (local: string) => (local ? new Date(local).toISOString() : '');

const lineFromLr = (l: any, hsn: string): Line => ({
  ...blankLine(hsn),
  key: l.id, lr_id: l.id, lr_number: s(l.lr_number), lr_date: s(l.lr_date), vehicle_number: s(l.vehicle_number), from_station: s(l.loading_station ?? l.from_station),
  to_station: s(l.delivery_station ?? l.to_station), description: s(l.description ?? 'Freight / transportation charges'), hsn_sac: s(l.hsn_sac ?? hsn), material: s(l.material),
  charged_weight: s(l.charged_weight), weight_unit: s(l.charged_weight_unit ?? l.weight_unit), rate: s(l.rate_per_mt ?? l.rate),
  freight_amount: s(l.freight_amount), loading_charges: s(l.loading_charges), unloading_charges: s(l.unloading_charges), other_charges: s(l.other_charges),
  reporting_at: toLocalInput(l.reporting_at), unloading_at: toLocalInput(l.unloading_at),
});
/** A saved invoice line (edit mode), any type. */
const lineFromSaved = (l: any, hsn: string): Line => (l.line_type === 'detention'
  ? { ...blankLine(hsn), key: `det-${++seq}`, line_type: 'detention', detention_lr_id: l.detention_lr_id ?? null, description: s(l.description), hsn_sac: s(l.hsn_sac ?? hsn),
    vehicle_number: s(l.vehicle_number), detention_charges: s(l.detention_charges), detention_adjustment_reason: s(l.detention_adjustment_reason),
    reporting_at: toLocalInput(l.reporting_at), unloading_at: toLocalInput(l.unloading_at) }
  : { ...lineFromLr(l, hsn), key: l.lr_id ?? `free-${++seq}` });

const lineAmount = (l: Line) => round2(num(l.freight_amount) + num(l.loading_charges) + num(l.unloading_charges) + num(l.other_charges) + (l.line_type === 'detention' ? num(l.detention_charges) : 0));
const timesInvalid = (l: Pick<Line, 'reporting_at' | 'unloading_at'>) => !!(l.reporting_at && l.unloading_at && new Date(l.unloading_at) < new Date(l.reporting_at));

export function InvoiceForm() {
  const { id } = useParams();
  const editing = !!id;
  const nav = useNavigate();
  const qc = useQueryClient();
  const settings = useCompanySettings();
  const nextNo = useQuery({ queryKey: ['sequences', 'invoice', 'next'], queryFn: () => get<{ next: string; mode: string }>('/settings/sequences/invoice/next'), enabled: !editing });
  const existing = useQuery({ queryKey: ['invoice', id], queryFn: () => get<any>(`/invoices/${id}`), enabled: editing });

  const [party, setParty] = useState<Party | null>(null);
  const [partyText, setPartyText] = useState('');
  const [h, setH] = useState<Record<string, string>>({ invoice_date: todayIST() });
  const [auto, setAuto] = useState(false);
  const [taxType, setTaxType] = useState<TaxType>('intra');
  const [taxManual, setTaxManual] = useState(false);
  const [rates, setRates] = useState({ cgst: '9', sgst: '9', igst: '18' });
  const [lines, setLines] = useState<Line[]>([]);
  const [saving, setSaving] = useState(false);
  const hsn = settings.data?.default_sac_code ?? '9965';
  const rules = useMemo(() => detentionRules(settings.data as unknown as Record<string, unknown>), [settings.data]);

  useEffect(() => { if (nextNo.data) setAuto(nextNo.data.mode === 'auto'); }, [nextNo.data]);
  useEffect(() => {
    if (!settings.data || editing) return;
    setRates({ cgst: s(Number(settings.data.cgst_rate)), sgst: s(Number(settings.data.sgst_rate)), igst: s(Number(settings.data.igst_rate)) });
    setH((x) => ({ ...x, due_date: addDays(x.invoice_date ?? todayIST(), settings.data!.invoice_due_days ?? 30), payment_terms: settings.data!.payment_terms ?? '' }));
  }, [settings.data, editing]);

  useEffect(() => {
    const inv = existing.data;
    if (!inv) return;
    setParty({ id: inv.party_id, name: inv.party_name, gstin: inv.party_gstin, state: inv.party_state, state_code: inv.party_state_code } as Party);
    setPartyText(inv.party_name);
    setH({ invoice_number: inv.invoice_number, invoice_date: inv.invoice_date, due_date: s(inv.due_date), vendor_code: s(inv.vendor_code), place_of_supply: s(inv.place_of_supply),
      party_address: s(inv.party_address), payment_terms: s(inv.payment_terms), notes: s(inv.notes) });
    setTaxType(inv.tax_type); setTaxManual(true);
    setRates({ cgst: s(Number(inv.cgst_rate) || Number(settings.data?.cgst_rate ?? 9)), sgst: s(Number(inv.sgst_rate) || Number(settings.data?.sgst_rate ?? 9)), igst: s(Number(inv.igst_rate) || Number(settings.data?.igst_rate ?? 18)) });
    setLines(inv.lines.map((l: any) => lineFromSaved(l, hsn)));
  }, [existing.data]); // eslint-disable-line react-hooks/exhaustive-deps

  const unbilled = useQuery({ queryKey: ['lrs', 'unbilled', party?.id], queryFn: () => get<any[]>('/lrs/unbilled', { party_id: party!.id }), enabled: !!party?.id });

  // auto tax type from states
  useEffect(() => {
    if (!party || taxManual) return;
    setTaxType(taxTypeForStates(settings.data?.state_code, party.state_code));
  }, [party, taxManual, settings.data?.state_code]);

  function pickParty(p: Party | null) {
    setParty(p);
    if (!p) return;
    setLines((ls) => ls.filter((l) => !l.lr_id && !l.detention_lr_id));
    setH((x) => ({ ...x, party_address: p.billing_address || p.address || '', place_of_supply: p.state ?? '' }));
  }

  const lrIds = new Set(lines.filter((l) => l.lr_id).map((l) => l.lr_id));
  // removing an LR also removes its detention claim
  const toggleLr = (l: any) => setLines((ls) => (lrIds.has(l.id) ? ls.filter((x) => x.lr_id !== l.id && x.detention_lr_id !== l.id) : [...ls, lineFromLr(l, hsn)]));
  const setLine = (key: string, k: keyof Line, v: string) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, [k]: v } : l)));
  const removeLine = (l: Line) => setLines((ls) => ls.filter((x) => x.key !== l.key && !(l.lr_id && x.detention_lr_id === l.lr_id)));

  /** Detention as the rules give it for an LR line (null if times are missing / invalid). */
  const detentionFor = (l: Pick<Line, 'reporting_at' | 'unloading_at'>): DetentionResult | null => {
    if (!l.reporting_at || !l.unloading_at || timesInvalid(l)) return null;
    return computeDetention(toIso(l.reporting_at), toIso(l.unloading_at), rules);
  };
  const lrLineOf = (d: Line) => lines.find((x) => x.lr_id && x.lr_id === d.detention_lr_id);
  function addDetention(l: Line) {
    const calc = detentionFor(l);
    if (!calc) return;
    if (!(calc.amount > 0)) { toast.info('No detention is chargeable for this waiting time with the current rules (Settings, Detention tab).'); return; }
    const det: Line = {
      ...blankLine(hsn), key: `det-${++seq}`, line_type: 'detention', detention_lr_id: l.lr_id, vehicle_number: l.vehicle_number,
      description: detentionDescription(l.lr_number, calc), detention_charges: String(calc.amount),
    };
    setLines((ls) => { const i = ls.findIndex((x) => x.key === l.key); const next = [...ls]; next.splice(i + 1, 0, det); return next; });
    toast.success(`Detention line added: ${formatINR(calc.amount)}. Review it before saving.`);
  }

  const taxable = round2(lines.reduce((t, l) => t + lineAmount(l), 0));
  const tax = useMemo(() => computeTax(taxable, taxType, { cgst: num(rates.cgst), sgst: num(rates.sgst), igst: num(rates.igst) }), [taxable, taxType, rates]);

  async function save() {
    if (!party?.id) return toast.error('Select the billing party');
    if (!lines.length) return toast.error('Select at least one LR or add a line');
    if (lines.some((l) => lineAmount(l) <= 0)) return toast.error('Every line needs an amount (freight / charges)');
    const badTimes = lines.findIndex((l) => timesInvalid(l));
    if (badTimes >= 0) return toast.error(`Line ${badTimes + 1}: unloading date/time cannot be earlier than the reporting date/time`);
    for (const [i, d] of lines.entries()) {
      if (d.line_type !== 'detention') continue;
      const src = lrLineOf(d);
      const calc = src ? detentionFor(src) : null;
      if (!calc) return toast.error(`Line ${i + 1}: enter the reporting and unloading date/time on LR ${src?.lr_number ?? ''} for this detention claim`);
      if (Math.abs(num(d.detention_charges) - calc.amount) > 0.009 && !d.detention_adjustment_reason.trim()) {
        return toast.error(`Line ${i + 1}: give a reason for changing the detention amount from the calculated ${formatINR(calc.amount)}`);
      }
    }
    if (!editing && !auto && !h.invoice_number?.trim()) return toast.error('Enter the invoice number or tick automatic numbering');
    setSaving(true);
    try {
      const body = {
        ...h, party_id: party.id, auto_number: auto && !h.invoice_number?.trim(), tax_type: taxType,
        cgst_rate: num(rates.cgst), sgst_rate: num(rates.sgst), igst_rate: num(rates.igst),
        lines: lines.map(({ key: _k, ...l }) => ({
          ...l, lr_id: l.lr_id ?? undefined, detention_lr_id: l.detention_lr_id ?? undefined,
          reporting_at: toIso(l.reporting_at), unloading_at: toIso(l.unloading_at),
          detention_charges: l.line_type === 'detention' ? l.detention_charges : '',
        })),
      };
      const inv = editing ? await put<any>(`/invoices/${id}`, body) : await post<any>('/invoices', body);
      qc.invalidateQueries({ queryKey: ['invoices'] }); qc.invalidateQueries({ queryKey: ['lrs'] }); qc.invalidateQueries({ queryKey: ['dashboard'] });
      toast.success(`Invoice ${inv.invoice_number} saved`);
      nav(`/billing/${inv.id}`);
    } catch (e) { toast.error(errorMessage(e)); } finally { setSaving(false); }
  }

  if (editing && existing.isLoading) return <div className="flex justify-center p-10"><Spinner /></div>;
  const availableLrs = [
    ...lines.filter((l) => l.lr_id && !(unbilled.data ?? []).some((u) => u.id === l.lr_id)).map((l) => ({ id: l.lr_id, lr_number: l.lr_number, lr_date: l.lr_date, vehicle_number: l.vehicle_number, loading_station: l.from_station, delivery_station: l.to_station, total_amount: lineAmount(l), material: l.material })),
    ...(unbilled.data ?? []),
  ];

  return (
    <div className="space-y-5 pb-24">
      <PageHeader title={editing ? `Edit invoice ${existing.data?.invoice_number}` : 'New invoice'} subtitle="Bill one or more finalised LRs of a party. Cancelled and already-billed LRs never appear here." />

      <Card title="Party & invoice details">
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-4">
          <Field label="Billing party" required className="md:col-span-2">
            <Combobox<Party> value={partyText} placeholder="Search party" disabled={editing}
              onTextChange={(t) => { setPartyText(t); if (!t) pickParty(null); }}
              onSelect={(o) => { if (o) { setPartyText(o.data.name); pickParty(o.data); } }}
              search={async (q) => (await get<{ rows: Party[] }>('/m/parties', { q, pageSize: 15 })).rows.map((p) => ({ id: p.id, label: p.name, sublabel: [p.gstin, p.state].filter(Boolean).join(' · '), data: p }))} />
            {party && <p className="mt-1 text-xs text-slate-500">GSTIN {party.gstin ?? 'not registered'} · {party.state ?? 'state unknown'} ({party.state_code ?? '–'})</p>}
          </Field>
          <Field label="Invoice number" required={!auto}>
            <Input value={h.invoice_number ?? ''} placeholder={auto ? `Auto: ${nextNo.data?.next ?? ''}` : `e.g. ${nextNo.data?.next ?? ''}`} onChange={(e) => setH({ ...h, invoice_number: e.target.value })} />
            {!editing && <label className="mt-1 flex items-center gap-1.5 text-xs text-slate-600"><input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} /> Automatic if blank (next {nextNo.data?.next})</label>}
          </Field>
          <Field label="Invoice date" required><Input type="date" value={h.invoice_date ?? ''} onChange={(e) => setH({ ...h, invoice_date: e.target.value })} /></Field>
          <Field label="Due date"><Input type="date" value={h.due_date ?? ''} onChange={(e) => setH({ ...h, due_date: e.target.value })} /></Field>
          <Field label="Vendor code (your code at the party)"><Input value={h.vendor_code ?? ''} onChange={(e) => setH({ ...h, vendor_code: e.target.value })} /></Field>
          <Field label="Place of supply"><Input value={h.place_of_supply ?? ''} onChange={(e) => setH({ ...h, place_of_supply: e.target.value })} /></Field>
          <Field label="Bill-to address (as printed)" className="md:col-span-2 lg:col-span-4"><Textarea value={h.party_address ?? ''} onChange={(e) => setH({ ...h, party_address: e.target.value })} /></Field>
        </div>
      </Card>

      {party && (
        <Card title="LRs to bill" actions={<Badge tone="navy">{lrIds.size} selected</Badge>} bodyClassName="p-0">
          {unbilled.isLoading ? <div className="p-6"><Spinner /></div> : !availableLrs.length ? (
            <p className="p-4 text-sm text-slate-500">No unbilled final LRs for this party. LRs show here when they are <strong>finalised</strong> and their billing party is {party.name}.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-slate-100 text-sm">
                <thead className="bg-slate-50"><tr>
                  <th className="th w-8"><input type="checkbox" aria-label="Select all LRs" checked={availableLrs.every((l) => lrIds.has(l.id))} onChange={(e) => {
                    if (e.target.checked) setLines((ls) => [...ls, ...availableLrs.filter((l) => !lrIds.has(l.id)).map((l) => lineFromLr(l, hsn))]);
                    else setLines((ls) => ls.filter((l) => !l.lr_id && !l.detention_lr_id));
                  }} /></th>
                  {['GR No.', 'Date', 'Vehicle', 'Route', 'Material', 'LR amount'].map((x) => <th key={x} className="th">{x}</th>)}
                </tr></thead>
                <tbody className="divide-y divide-slate-100">
                  {availableLrs.map((l) => (
                    <tr key={l.id} className="cursor-pointer hover:bg-navy-50/40" onClick={() => toggleLr(l)}>
                      <td className="td"><input type="checkbox" readOnly checked={lrIds.has(l.id)} aria-label={`Bill LR ${l.lr_number}`} /></td>
                      <td className="td font-semibold">{l.lr_number}</td><td className="td">{formatDate(l.lr_date)}</td><td className="td whitespace-nowrap">{vehicleFmt(l.vehicle_number)}</td>
                      <td className="td text-xs">{l.loading_station} → {l.delivery_station}</td><td className="td text-xs">{l.material}</td>
                      <td className="td text-right">{l.total_amount ? formatINR(l.total_amount) : <span className="text-amber-700">no amount on LR</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}

      <Card title="Invoice lines" actions={<Button size="sm" variant="secondary" icon={<Plus className="h-4 w-4" />} onClick={() => setLines((l) => [...l, freeLine(hsn)])}>Add other line</Button>}>
        {!lines.length ? <p className="text-sm text-slate-500">Tick LRs above, or add a line (e.g. material shifting).</p> : (
          <div className="space-y-3">
            {lines.map((l, i) => l.line_type === 'detention'
              ? <DetentionLine key={l.key} index={i} line={l} source={lrLineOf(l)} calc={(() => { const src = lrLineOf(l); return src ? detentionFor(src) : null; })()}
                  onChange={(k, v) => setLine(l.key, k, v)} onRemove={() => removeLine(l)} />
              : (
              <div key={l.key} className="rounded-lg border border-slate-200 p-3">
                <div className="mb-2 flex items-center justify-between text-sm">
                  <span className="font-semibold text-navy-900">{i + 1}. {l.lr_id ? `LR ${l.lr_number} · ${formatDate(l.lr_date)} · ${vehicleFmt(l.vehicle_number)}` : 'Other line'}</span>
                  <Button size="sm" variant="ghost" aria-label="Remove line" icon={<Trash2 className="h-4 w-4 text-red-500" />} onClick={() => removeLine(l)} />
                </div>
                <div className="grid grid-cols-2 gap-2 md:grid-cols-4 lg:grid-cols-8">
                  <div className="col-span-2"><label className="label">Description</label><input className="input" value={l.description} onChange={(e) => setLine(l.key, 'description', e.target.value)} /></div>
                  <div><label className="label">From</label><input className="input" value={l.from_station} onChange={(e) => setLine(l.key, 'from_station', e.target.value)} /></div>
                  <div><label className="label">To</label><input className="input" value={l.to_station} onChange={(e) => setLine(l.key, 'to_station', e.target.value)} /></div>
                  <div><label className="label">HSN/SAC</label><input className="input" value={l.hsn_sac} onChange={(e) => setLine(l.key, 'hsn_sac', e.target.value)} /></div>
                  <div><label className="label">Weight</label><input className="input" value={l.charged_weight} inputMode="decimal" onChange={(e) => setLine(l.key, 'charged_weight', e.target.value)} /></div>
                  <div><label className="label">Unit</label><select className="input" value={l.weight_unit} onChange={(e) => setLine(l.key, 'weight_unit', e.target.value)}><option value="">—</option><option>KG</option><option>MT</option></select></div>
                  <div><label className="label">Rate</label><input className="input" value={l.rate} inputMode="decimal" onChange={(e) => setLine(l.key, 'rate', e.target.value)} /></div>
                  {(['freight_amount', 'loading_charges', 'unloading_charges', 'other_charges'] as const).map((k) => (
                    <div key={k}><label className="label">{k.replace('_amount', '').replace('_charges', '').replace('_', ' ')} ₹</label><input className="input" inputMode="decimal" value={l[k]} onChange={(e) => setLine(l.key, k, e.target.value)} /></div>
                  ))}
                  <div className="col-span-2 flex items-end justify-end text-sm"><span className="text-slate-500">Line amount&nbsp;</span><strong>{formatINR(lineAmount(l))}</strong></div>
                </div>
                {l.lr_id && <UnloadingTimes line={l} calc={detentionFor(l)} hasClaim={lines.some((x) => x.detention_lr_id === l.lr_id)}
                  onChange={(k, v) => setLine(l.key, k, v)} onAddDetention={() => addDetention(l)} />}
              </div>
            ))}
          </div>
        )}
      </Card>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <Card title="GST">
          <div className="grid grid-cols-2 gap-3">
            <Field label="Tax type" className="col-span-2" hint={taxManual ? 'Set manually' : 'Chosen automatically from the party state vs. your state (Rajasthan, 08)'}>
              <Select value={taxType} onChange={(e) => { setTaxManual(true); setTaxType(e.target.value as TaxType); }}>
                <option value="intra">CGST + SGST (same state)</option>
                <option value="inter">IGST (other state)</option>
                <option value="rcm">Reverse charge (RCM): no GST on invoice</option>
                <option value="exempt">Exempt / no GST</option>
              </Select>
            </Field>
            {taxType === 'intra' && <>
              <Field label="CGST %"><Input inputMode="decimal" value={rates.cgst} onChange={(e) => setRates({ ...rates, cgst: e.target.value })} /></Field>
              <Field label="SGST %"><Input inputMode="decimal" value={rates.sgst} onChange={(e) => setRates({ ...rates, sgst: e.target.value })} /></Field>
            </>}
            {taxType === 'inter' && <Field label="IGST %"><Input inputMode="decimal" value={rates.igst} onChange={(e) => setRates({ ...rates, igst: e.target.value })} /></Field>}
          </div>
          <Field label="Payment terms" className="mt-3"><Input value={h.payment_terms ?? ''} onChange={(e) => setH({ ...h, payment_terms: e.target.value })} /></Field>
          <Field label="Notes (printed)" className="mt-3"><Textarea value={h.notes ?? ''} onChange={(e) => setH({ ...h, notes: e.target.value })} /></Field>
        </Card>
        <Card title="Totals (preview; the server recalculates on save)">
          <div className="space-y-1 text-sm">
            <div className="flex justify-between"><span>Taxable value</span><strong>{formatINR(tax.taxable)}</strong></div>
            {taxType === 'intra' && <><div className="flex justify-between"><span>CGST @ {rates.cgst}%</span><span>{formatINR(tax.cgst_amount)}</span></div><div className="flex justify-between"><span>SGST @ {rates.sgst}%</span><span>{formatINR(tax.sgst_amount)}</span></div></>}
            {taxType === 'inter' && <div className="flex justify-between"><span>IGST @ {rates.igst}%</span><span>{formatINR(tax.igst_amount)}</span></div>}
            {tax.round_off !== 0 && <div className="flex justify-between"><span>Round off</span><span>{formatINR(tax.round_off)}</span></div>}
            <div className="flex justify-between border-t border-slate-200 pt-2 text-lg"><span>Grand total</span><strong className="text-navy-900">{formatINR(tax.grand_total)}</strong></div>
            <p className="text-xs text-slate-500">{amountInWords(tax.grand_total)}</p>
          </div>
        </Card>
      </div>

      <div className="fixed inset-x-0 bottom-0 z-20 border-t border-slate-200 bg-white/95 px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur lg:left-64">
        <div className="mx-auto flex max-w-7xl items-center justify-end gap-2">
          <span className="mr-auto text-sm text-slate-600">{lines.length} line(s) · Grand total <strong>{formatINR(tax.grand_total)}</strong></span>
          <Button variant="outline" onClick={() => nav(-1)}>Cancel</Button>
          <Button loading={saving} icon={<Save className="h-4 w-4" />} onClick={save}>{editing ? 'Save changes' : 'Create invoice'}</Button>
        </div>
      </div>
    </div>
  );
}

/** Reporting / unloading at the unloading point for an LR line, with the detention preview. */
function UnloadingTimes({ line, calc, hasClaim, onChange, onAddDetention }: {
  line: Line; calc: DetentionResult | null; hasClaim: boolean; onChange: (k: keyof Line, v: string) => void; onAddDetention: () => void;
}) {
  const invalid = timesInvalid(line);
  return (
    <div className="mt-3 rounded-lg bg-slate-50 p-3">
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
        <div>
          <label className="label" htmlFor={`rep-${line.key}`}>Reporting at unloading point</label>
          <input id={`rep-${line.key}`} className="input" type="datetime-local" value={line.reporting_at} onChange={(e) => onChange('reporting_at', e.target.value)} />
        </div>
        <div>
          <label className="label" htmlFor={`unl-${line.key}`}>Unloading completed</label>
          <input id={`unl-${line.key}`} className={`input ${invalid ? 'input-error' : ''}`} type="datetime-local" value={line.unloading_at} min={line.reporting_at || undefined}
            onChange={(e) => onChange('unloading_at', e.target.value)} />
        </div>
        <div className="flex items-end text-sm lg:col-span-2">
          {invalid ? <p className="text-red-600">Unloading cannot be earlier than reporting.</p>
            : calc ? (
              <div className="flex w-full flex-wrap items-center justify-between gap-2">
                <p className="text-slate-700"><Clock className="mr-1 inline h-4 w-4 text-slate-400" />
                  Waiting <strong>{hoursText(calc.total_hours)}</strong> · free {hoursText(calc.free_hours)} · chargeable <strong>{calc.chargeable_hours} h</strong>
                  {calc.amount > 0 && <> → {calc.units} {calc.basis === 'day' ? 'day(s)' : 'hour(s)'} × {formatINR(calc.rate)} = <strong>{formatINR(calc.amount)}</strong></>}
                </p>
                {hasClaim ? <Badge tone="navy">Detention line added</Badge>
                  : calc.amount > 0 && <Button size="sm" variant="outline" icon={<Plus className="h-4 w-4" />} onClick={onAddDetention}>Add detention line</Button>}
              </div>
            ) : <p className="text-slate-500">Enter both times to see waiting time and detention.</p>}
        </div>
      </div>
    </div>
  );
}

/** A detention claim line: calculation from the rules, claimed amount editable with a reason. */
function DetentionLine({ index, line, source, calc, onChange, onRemove }: {
  index: number; line: Line; source?: Line; calc: DetentionResult | null; onChange: (k: keyof Line, v: string) => void; onRemove: () => void;
}) {
  const adjusted = !!calc && Math.abs(num(line.detention_charges) - calc.amount) > 0.009;
  return (
    <div className="rounded-lg border border-amber-200 bg-amber-50/40 p-3">
      <div className="mb-2 flex items-center justify-between text-sm">
        <span className="font-semibold text-navy-900">{index + 1}. Detention claim{source ? ` · LR ${source.lr_number}` : ''}</span>
        <Button size="sm" variant="ghost" aria-label="Remove line" icon={<Trash2 className="h-4 w-4 text-red-500" />} onClick={onRemove} />
      </div>
      {calc ? (
        <p className="mb-2 text-sm text-slate-700">
          Waiting {hoursText(calc.total_hours)} − free {hoursText(calc.free_hours)} → chargeable {calc.chargeable_hours} h →{' '}
          {calc.units} {calc.basis === 'day' ? 'day(s)' : 'hour(s)'} × {formatINR(calc.rate)} = <strong>{formatINR(calc.amount)}</strong> (calculated)
        </p>
      ) : <p className="mb-2 text-sm text-red-600">Enter the reporting and unloading date/time on LR {source?.lr_number ?? ''} above.</p>}
      <div className="grid grid-cols-1 gap-2 md:grid-cols-4">
        <div className="md:col-span-2"><label className="label">Description (printed)</label><input className="input" value={line.description} onChange={(e) => onChange('description', e.target.value)} /></div>
        <div>
          <label className="label">Detention amount to claim ₹</label>
          <input className="input" inputMode="decimal" aria-label="Detention amount" value={line.detention_charges} onChange={(e) => onChange('detention_charges', e.target.value)} />
          {calc && adjusted && <button type="button" className="card-link mt-1" onClick={() => onChange('detention_charges', String(calc.amount))}>Use calculated {formatINR(calc.amount)}</button>}
        </div>
        <div><label className="label">HSN/SAC</label><input className="input" value={line.hsn_sac} onChange={(e) => onChange('hsn_sac', e.target.value)} /></div>
        {adjusted && (
          <div className="md:col-span-4">
            <label className="label">Reason for changing the calculated amount (kept on record)</label>
            <input className="input" aria-label="Adjustment reason" value={line.detention_adjustment_reason} placeholder="e.g. Agreed with party for 1 day only"
              onChange={(e) => onChange('detention_adjustment_reason', e.target.value)} />
          </div>
        )}
      </div>
    </div>
  );
}
