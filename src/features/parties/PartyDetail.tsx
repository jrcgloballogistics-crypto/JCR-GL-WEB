import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { BookOpen, ClipboardList, MapPin, Pencil, Plus, Star, Trash2 } from 'lucide-react';
import { del, errorMessage, get, post, put } from '@/lib/api';
import { GSTIN_RE, PIN_RE, STATES, stateByCode, stateByName, cleanGstin } from '@/lib/india';
import { formatDate, formatINR } from '@/lib/format';
import type { Party, PartyAddress } from '@/lib/types';
import { Badge, Button, ConfirmDialog, Field, Input, Modal, Select, Spinner, Textarea } from '@/components/ui';
import { PARTY_TYPE_LABEL } from './partyConfig';

function Row({ label, value }: { label: string; value?: string | null }) {
  return (
    <div className="grid grid-cols-3 gap-2 py-1.5 text-sm">
      <dt className="text-slate-500">{label}</dt>
      <dd className="col-span-2 whitespace-pre-line font-medium text-slate-800">{value || '—'}</dd>
    </div>
  );
}

interface Summary { as_consignor: number; as_consignee: number; as_billing: number; last_lr_date: string | null; lrs: { id: string; lr_number: string; lr_date: string; status: string; delivery_station: string | null; total_amount: string | null }[] }

export function PartyDetail({ party, canWrite }: { party: Party; canWrite: boolean }) {
  const summary = useQuery({ queryKey: ['parties', 'summary', party.id], queryFn: () => get<Summary>(`/history-summary/party/${party.id}`) });
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone="navy">{PARTY_TYPE_LABEL[party.party_type]}</Badge>
        <Badge>P-{String(party.party_code).padStart(4, '0')}</Badge>
        {!party.is_active && <Badge tone="red">Inactive</Badge>}
        <Link to={`/ledger/${party.id}`} className="ml-auto inline-flex items-center gap-1 text-sm font-medium text-navy-700 hover:underline"><BookOpen className="h-4 w-4" /> Party ledger</Link>
      </div>
      <dl className="divide-y divide-slate-100">
        <Row label="GSTIN" value={party.gstin} />
        <Row label="PAN" value={party.pan} />
        <Row label="Address" value={party.address} />
        <Row label="City / District" value={[party.city, party.district].filter(Boolean).join(', ')} />
        <Row label="State" value={party.state ? `${party.state} (${party.state_code ?? ''})` : null} />
        <Row label="PIN" value={party.pin_code} />
        <Row label="Billing address" value={party.billing_address} />
        <Row label="Contact person" value={party.contact_person} />
        <Row label="Mobile" value={[party.mobile, party.alt_mobile].filter(Boolean).join(' / ')} />
        <Row label="Email" value={party.email} />
        <Row label="Opening balance" value={Number(party.opening_balance) ? `${formatINR(party.opening_balance)}${party.opening_balance_date ? ` as on ${formatDate(party.opening_balance_date)}` : ''}` : null} />
        <Row label="Notes" value={party.notes} />
      </dl>

      <PartyAddresses party={party} canWrite={canWrite} />

      <section>
        <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold text-navy-900"><ClipboardList className="h-4 w-4" /> LR history</h3>
        {summary.isLoading ? <Spinner /> : summary.data && (
          <>
            <div className="mb-3 grid grid-cols-3 gap-2 text-center">
              {([['As consignor', summary.data.as_consignor], ['As consignee', summary.data.as_consignee], ['Billed to', summary.data.as_billing]] as const).map(([l, v]) => (
                <div key={l} className="rounded-lg bg-slate-50 p-2"><div className="text-lg font-bold text-navy-900">{v}</div><div className="text-xs text-slate-500">{l}</div></div>
              ))}
            </div>
            {summary.data.lrs.length ? (
              <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200 text-sm">
                {summary.data.lrs.slice(0, 15).map((l) => (
                  <li key={l.id} className="flex items-center justify-between px-3 py-2">
                    <Link to={`/lr/${l.id}`} className="font-medium text-navy-700 hover:underline">GR {l.lr_number}</Link>
                    <span className="text-xs text-slate-500">{formatDate(l.lr_date)} · {l.delivery_station ?? ''} · {l.total_amount ? formatINR(l.total_amount) : ''} {l.status !== 'final' && <Badge tone={l.status === 'cancelled' ? 'red' : 'slate'}>{l.status}</Badge>}</span>
                  </li>
                ))}
              </ul>
            ) : <p className="text-sm text-slate-500">No LRs yet.</p>}
          </>
        )}
      </section>
    </div>
  );
}

const emptyAddr = { label: 'Branch', address: '', city: '', district: '', state: '', state_code: '', pin_code: '', gstin: '', contact_person: '', mobile: '', is_default: false };
type AddrForm = typeof emptyAddr;

export function PartyAddresses({ party, canWrite }: { party: Party; canWrite: boolean }) {
  const qc = useQueryClient();
  const key = ['party_addresses', party.id];
  const { data, isLoading } = useQuery({
    queryKey: key,
    queryFn: async () => (await get<{ rows: PartyAddress[] }>('/m/party_addresses', { party_id: party.id, status: 'all', pageSize: 100 })).rows,
  });
  const [editing, setEditing] = useState<PartyAddress | 'new' | null>(null);
  const [form, setForm] = useState<AddrForm>(emptyAddr);
  const [err, setErr] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState<PartyAddress | null>(null);

  function open(a: PartyAddress | 'new') {
    setEditing(a);
    setErr({});
    setForm(a === 'new' ? emptyAddr : {
      label: a.label, address: a.address, city: a.city ?? '', district: a.district ?? '', state: a.state ?? '',
      state_code: a.state_code ?? '', pin_code: a.pin_code ?? '', gstin: a.gstin ?? '', contact_person: a.contact_person ?? '',
      mobile: a.mobile ?? '', is_default: a.is_default,
    });
  }

  function set<K extends keyof AddrForm>(k: K, v: AddrForm[K]) {
    setForm((f) => {
      const n = { ...f, [k]: v };
      if (k === 'gstin') {
        const g = cleanGstin(String(v));
        if (GSTIN_RE.test(g)) { n.gstin = g; n.state_code = g.slice(0, 2); n.state = stateByCode(n.state_code)?.name ?? n.state; }
      }
      if (k === 'state') n.state_code = stateByName(String(v))?.code ?? n.state_code;
      return n;
    });
  }

  async function save() {
    const e: Record<string, string> = {};
    if (!form.address.trim()) e.address = 'Address is required';
    if (form.gstin && !GSTIN_RE.test(form.gstin.toUpperCase())) e.gstin = 'Invalid GSTIN';
    if (form.pin_code && !PIN_RE.test(form.pin_code)) e.pin_code = '6 digits';
    setErr(e);
    if (Object.keys(e).length) return;
    setSaving(true);
    try {
      if (editing === 'new') await post('/m/party_addresses', { ...form, party_id: party.id });
      else await put(`/m/party_addresses/${(editing as PartyAddress).id}`, form);
      toast.success('Address saved');
      setEditing(null);
      qc.invalidateQueries({ queryKey: key });
    } catch (x) {
      toast.error(errorMessage(x));
    } finally {
      setSaving(false);
    }
  }

  async function remove() {
    if (!deleting) return;
    try {
      await del(`/m/party_addresses/${deleting.id}`);
      toast.success('Address removed');
      setDeleting(null);
      qc.invalidateQueries({ queryKey: key });
    } catch (e) { toast.error(errorMessage(e)); }
  }

  return (
    <section>
      <div className="mb-2 flex items-center justify-between">
        <h3 className="flex items-center gap-2 text-sm font-semibold text-navy-900"><MapPin className="h-4 w-4" /> Other addresses / GST registrations</h3>
        {canWrite && <Button size="sm" variant="secondary" icon={<Plus className="h-3.5 w-3.5" />} onClick={() => open('new')}>Add address</Button>}
      </div>
      {isLoading ? <Spinner /> : !data?.length ? (
        <p className="text-sm text-slate-500">None. Add other plants, godowns or branch GSTINs of the same party here. They can be picked in the LR form.</p>
      ) : (
        <ul className="space-y-2">
          {data.map((a) => (
            <li key={a.id} className="rounded-lg border border-slate-200 p-3 text-sm">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="flex items-center gap-2 font-semibold text-slate-800">
                    {a.label} {a.is_default && <Badge tone="amber"><Star className="mr-1 h-3 w-3" />Default</Badge>}
                  </div>
                  <p className="whitespace-pre-line text-slate-600">{a.address}</p>
                  <p className="text-xs text-slate-500">
                    {[a.city, a.district, a.state, a.pin_code].filter(Boolean).join(', ')}
                    {a.gstin && <> · <span className="font-mono">{a.gstin}</span></>}
                  </p>
                </div>
                {canWrite && (
                  <div className="flex gap-1">
                    <Button size="sm" variant="ghost" icon={<Pencil className="h-4 w-4" />} onClick={() => open(a)} aria-label="Edit address" />
                    <Button size="sm" variant="ghost" icon={<Trash2 className="h-4 w-4 text-red-500" />} onClick={() => setDeleting(a)} aria-label="Delete address" />
                  </div>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}

      <Modal open={!!editing} onClose={() => setEditing(null)} title={editing === 'new' ? 'Add address' : 'Edit address'}
        footer={<><Button variant="outline" onClick={() => setEditing(null)}>Cancel</Button><Button loading={saving} onClick={save}>Save address</Button></>}>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Label"><Input value={form.label} onChange={(e) => set('label', e.target.value)} placeholder="Plant 2 / Godown / Head office" /></Field>
          <Field label="GSTIN (if different)" error={err.gstin}><Input className="uppercase" value={form.gstin} onChange={(e) => set('gstin', e.target.value)} /></Field>
          <Field label="Address" required error={err.address} className="sm:col-span-2"><Textarea value={form.address} onChange={(e) => set('address', e.target.value)} /></Field>
          <Field label="City"><Input value={form.city} onChange={(e) => set('city', e.target.value)} /></Field>
          <Field label="District"><Input value={form.district} onChange={(e) => set('district', e.target.value)} /></Field>
          <Field label="State">
            <Select value={form.state} onChange={(e) => set('state', e.target.value)}>
              <option value="">— Select —</option>
              {STATES.map((s) => <option key={s.code} value={s.name}>{s.code} · {s.name}</option>)}
            </Select>
          </Field>
          <Field label="PIN code" error={err.pin_code}><Input value={form.pin_code} onChange={(e) => set('pin_code', e.target.value)} /></Field>
          <Field label="Contact person"><Input value={form.contact_person} onChange={(e) => set('contact_person', e.target.value)} /></Field>
          <Field label="Mobile"><Input value={form.mobile} onChange={(e) => set('mobile', e.target.value)} /></Field>
          <label className="flex items-center gap-2 text-sm sm:col-span-2">
            <input type="checkbox" checked={form.is_default} onChange={(e) => set('is_default', e.target.checked)} className="h-4 w-4 rounded border-slate-300" />
            Use this as the default address for this party in new LRs
          </label>
        </div>
      </Modal>

      <ConfirmDialog open={!!deleting} title="Remove address?" danger confirmLabel="Remove" onClose={() => setDeleting(null)} onConfirm={remove}
        message={<>“{deleting?.label}” will be removed. LRs already made keep their saved address.</>} />
    </section>
  );
}
