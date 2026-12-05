import { Users } from 'lucide-react';
import { get } from '@/lib/api';
import { cleanGstin, GSTIN_RE, MOBILE_RE, PIN_RE, stateByCode, stateByName } from '@/lib/india';
import { formatINR } from '@/lib/format';
import type { Party } from '@/lib/types';
import { Badge } from '@/components/ui';
import type { FieldDef, FormValues, MasterConfig } from '@/features/masters/types';
import { PartyDetail } from './PartyDetail';

export const PARTY_TYPE_LABEL: Record<Party['party_type'], string> = {
  consignor: 'Consignor', consignee: 'Consignee', both: 'Consignor & Consignee',
};

const mobile = (v: string) => (MOBILE_RE.test(v.replace(/\D/g, '').slice(-10)) ? undefined : 'Enter a 10-digit mobile number');

export const partyFields: FieldDef[] = [
  { section: 'Party details', name: 'name', label: 'Party name', type: 'text', required: true, wide: true, placeholder: 'e.g. Sirhind Steels' },
  {
    section: 'Party details', name: 'party_type', label: 'Party type', type: 'select', required: true,
    options: [
      { value: 'both', label: 'Consignor & Consignee (both)' },
      { value: 'consignor', label: 'Consignor only' },
      { value: 'consignee', label: 'Consignee only' },
    ],
    hint: 'A party marked "both" can be picked on either side of an LR and as billing party.',
  },
  {
    section: 'Party details', name: 'gstin', label: 'GSTIN', type: 'text', upper: true, placeholder: '22AAAAA0000A1Z5',
    hint: 'State, state code and PAN fill in automatically. Pasting "GSTIN/UIN : …" is fine.',
    validate: (v) => (GSTIN_RE.test(cleanGstin(v)) ? undefined : 'GSTIN must be 15 characters, e.g. 22AAAAA0000A1Z5'),
  },
  { section: 'Address', name: 'address', label: 'Full address', type: 'textarea', wide: true, placeholder: 'Plot / street / area' },
  { section: 'Address', name: 'city', label: 'City / Town', type: 'text' },
  { section: 'Address', name: 'district', label: 'District', type: 'text' },
  { section: 'Address', name: 'state', label: 'State', type: 'state' },
  { section: 'Address', name: 'state_code', label: 'State code', type: 'text', placeholder: '08', validate: (v) => (/^\d{2}$/.test(v) ? undefined : '2 digits') },
  { section: 'Address', name: 'pin_code', label: 'PIN code', type: 'text', validate: (v) => (PIN_RE.test(v) ? undefined : '6 digits') },
  { section: 'Address', name: 'billing_address', label: 'Billing address (if different)', type: 'textarea', wide: true },
  { section: 'Contact', name: 'contact_person', label: 'Contact person', type: 'text' },
  { section: 'Contact', name: 'mobile', label: 'Mobile number', type: 'tel', validate: mobile },
  { section: 'Contact', name: 'alt_mobile', label: 'Alternate number', type: 'tel' },
  { section: 'Contact', name: 'email', label: 'Email', type: 'email' },
  { section: 'Accounts', name: 'opening_balance', label: 'Opening balance (₹)', type: 'number', hint: 'Amount the party owed you when you started using this system. Use minus (−) for an advance you hold.' },
  { section: 'Accounts', name: 'opening_balance_date', label: 'Opening balance as on', type: 'date' },
  { section: 'Accounts', name: 'pan', label: 'PAN', type: 'text', upper: true },
  { section: 'Accounts', name: 'notes', label: 'Notes', type: 'textarea', wide: true },
];

export function deriveParty(changed: string, v: FormValues): Partial<FormValues> {
  if (changed === 'gstin') {
    const g = cleanGstin(v.gstin);
    const out: Partial<FormValues> = {};
    if (GSTIN_RE.test(g)) {
      if (g !== v.gstin) out.gstin = g;
      out.state_code = g.slice(0, 2);
      const st = stateByCode(g.slice(0, 2));
      if (st) out.state = st.name;
      out.pan = g.slice(2, 12);
    }
    return out;
  }
  if (changed === 'state') {
    const st = stateByName(v.state);
    return st ? { state_code: st.code } : {};
  }
  return {};
}

export const partyConfig: MasterConfig<Party> = {
  resource: 'parties',
  historyTable: 'parties',
  title: 'Party Master',
  singular: 'Party',
  subtitle: 'Consignors, consignees and billing parties. Their details auto-fill in LRs and invoices.',
  icon: <Users className="h-6 w-6" />,
  searchPlaceholder: 'Search by party name, GSTIN, mobile, city or party ID…',
  fields: partyFields,
  defaults: { party_type: 'both' },
  writePermission: 'parties.write',
  derive: deriveParty,
  documentLink: 'party_id',
  rowTitle: (p) => p.name,
  rowSubtitle: (p) => (
    <span className="flex flex-wrap gap-x-3">
      {p.gstin ? <span className="font-mono">{p.gstin}</span> : <Badge tone="amber">No GSTIN</Badge>}
      {p.city && <span>{p.city}{p.state ? `, ${p.state}` : ''}</span>}
      {p.mobile && <span>{p.mobile}</span>}
    </span>
  ),
  columns: [
    { key: 'party_code', label: 'ID', className: 'w-16 text-slate-400', render: (p) => `P-${String(p.party_code).padStart(4, '0')}` },
    {
      key: 'name', label: 'Party', render: (p) => (
        <div>
          <div className="font-semibold text-navy-900">{p.name}</div>
          {p.address && <div className="line-clamp-1 max-w-md text-xs text-slate-500">{p.address}</div>}
        </div>
      ),
    },
    { key: 'gstin', label: 'GSTIN', render: (p) => (p.gstin ? <span className="font-mono text-xs">{p.gstin}</span> : <Badge tone="amber">Missing</Badge>) },
    { key: 'state', label: 'State', render: (p) => (p.state ? `${p.state} (${p.state_code ?? '–'})` : '—') },
    { key: 'mobile', label: 'Contact', render: (p) => <div>{p.mobile ?? '—'}{p.contact_person && <div className="text-xs text-slate-500">{p.contact_person}</div>}</div> },
    { key: 'party_type', label: 'Type', render: (p) => <Badge tone={p.party_type === 'both' ? 'navy' : 'slate'}>{PARTY_TYPE_LABEL[p.party_type]}</Badge> },
  ],
  exportColumns: [
    { key: 'party_code', label: 'Party ID', type: 'number' }, { key: 'name', label: 'Party name' }, { key: 'party_type', label: 'Type' },
    { key: 'gstin', label: 'GSTIN' }, { key: 'pan', label: 'PAN' }, { key: 'address', label: 'Address' }, { key: 'city', label: 'City' },
    { key: 'district', label: 'District' }, { key: 'state', label: 'State' }, { key: 'state_code', label: 'State code' }, { key: 'pin_code', label: 'PIN' },
    { key: 'contact_person', label: 'Contact person' }, { key: 'mobile', label: 'Mobile' }, { key: 'alt_mobile', label: 'Alternate' },
    { key: 'email', label: 'Email' }, { key: 'billing_address', label: 'Billing address' }, { key: 'opening_balance', label: 'Opening balance', type: 'money' },
    { key: 'notes', label: 'Notes' },
  ],
  duplicateCheck: async (v, editingId) => {
    const data = await get<{ name: string; gstin: string | null }[]>('/check/party-duplicates', { name: v.name, gstin: cleanGstin(v.gstin) || undefined, exclude: editingId });
    if (!data.length) return null;
    return `Possible duplicate: ${data.map((d) => `${d.name}${d.gstin ? ` (${d.gstin})` : ''}`).join('; ')} already exists. ` +
      'Different branches of one company can share a name or GSTIN, so you may still save.';
  },
  detail: (p, canWrite) => <PartyDetail party={p} canWrite={canWrite} />,
};

export const partyBalanceText = (n: number) => (n >= 0 ? `${formatINR(n)} receivable` : `${formatINR(-n)} advance`);
