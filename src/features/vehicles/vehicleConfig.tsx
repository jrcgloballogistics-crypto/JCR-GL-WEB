import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Truck } from 'lucide-react';
import { get } from '@/lib/api';
import { formatVehicleNo, MOBILE_RE, normalizeVehicleNo } from '@/lib/india';
import { daysUntil, formatDate, formatINR, formatNumber } from '@/lib/format';
import type { Vehicle } from '@/lib/types';
import { Badge, Spinner } from '@/components/ui';
import type { FieldDef, MasterConfig } from '@/features/masters/types';

export const VEHICLE_TYPES = ['Trailer', 'Truck (10 wheel)', 'Truck (12 wheel)', 'Truck (14 wheel)', 'Truck (6 wheel)', 'Tipper', 'Container', 'Open Body', 'LCV / Pickup', 'Tanker', 'Other'];

export const vehicleFields: FieldDef[] = [
  {
    section: 'Vehicle', name: 'vehicle_number', label: 'Vehicle number', type: 'text', required: true, upper: true,
    placeholder: 'RJ27GB7723', hint: 'Spaces and dashes are removed automatically.',
    validate: (v) => (/^[A-Z]{2}\d{1,2}[A-Z]{0,3}\d{1,4}$|^\d{2}BH\d{4}[A-Z]{1,2}$/.test(normalizeVehicleNo(v)) ? undefined : 'Looks unusual. Expected format like RJ27GB7723'),
  },
  { section: 'Vehicle', name: 'vehicle_type', label: 'Vehicle type', type: 'select', options: VEHICLE_TYPES.map((t) => ({ value: t, label: t })) },
  { section: 'Vehicle', name: 'capacity', label: 'Capacity', type: 'number', placeholder: '30' },
  { section: 'Vehicle', name: 'capacity_unit', label: 'Capacity unit', type: 'select', required: true, options: [{ value: 'MT', label: 'MT (tonnes)' }, { value: 'KG', label: 'KG' }] },
  { section: 'Vehicle', name: 'category', label: 'Category', type: 'select', required: true,
    options: [{ value: 'own', label: 'Own vehicle' }, { value: 'attached', label: 'Attached' }, { value: 'market', label: 'Market / hired' }] },
  { section: 'Owner', name: 'owner_name', label: 'Owner name', type: 'text' },
  { section: 'Owner', name: 'owner_mobile', label: 'Owner mobile', type: 'tel', validate: (v) => (MOBILE_RE.test(v.replace(/\D/g, '').slice(-10)) ? undefined : '10-digit mobile') },
  { section: 'Documents & expiry dates', name: 'rc_number', label: 'RC number', type: 'text', upper: true },
  { section: 'Documents & expiry dates', name: 'rc_expiry', label: 'RC valid till', type: 'date' },
  { section: 'Documents & expiry dates', name: 'insurance_company', label: 'Insurance company', type: 'text' },
  { section: 'Documents & expiry dates', name: 'insurance_policy_no', label: 'Insurance policy no.', type: 'text' },
  { section: 'Documents & expiry dates', name: 'insurance_expiry', label: 'Insurance valid till', type: 'date' },
  { section: 'Documents & expiry dates', name: 'fitness_expiry', label: 'Fitness valid till', type: 'date' },
  { section: 'Documents & expiry dates', name: 'permit_number', label: 'Permit number', type: 'text' },
  { section: 'Documents & expiry dates', name: 'permit_expiry', label: 'Permit valid till', type: 'date' },
  { section: 'Documents & expiry dates', name: 'puc_number', label: 'PUC certificate no.', type: 'text' },
  { section: 'Documents & expiry dates', name: 'puc_expiry', label: 'PUC valid till', type: 'date' },
  { section: 'Other', name: 'notes', label: 'Notes', type: 'textarea', wide: true },
];

const DOCS: [keyof Vehicle, string][] = [
  ['insurance_expiry', 'Insurance'], ['fitness_expiry', 'Fitness'], ['permit_expiry', 'Permit'], ['puc_expiry', 'PUC'], ['rc_expiry', 'RC'],
];

export function vehicleDocStatus(v: Vehicle): { tone: 'green' | 'amber' | 'red' | 'slate'; text: string } {
  let worst: { d: number; label: string } | null = null;
  for (const [k, label] of DOCS) {
    const d = daysUntil(v[k] as string | null);
    if (d !== null && (worst === null || d < worst.d)) worst = { d, label };
  }
  if (!worst) return { tone: 'slate', text: 'No dates' };
  if (worst.d < 0) return { tone: 'red', text: `${worst.label} expired` };
  if (worst.d <= 30) return { tone: 'amber', text: `${worst.label} in ${worst.d}d` };
  return { tone: 'green', text: 'Valid' };
}

const CATEGORY = { own: 'Own', attached: 'Attached', market: 'Market' } as const;

function VehicleDetail({ v }: { v: Vehicle }) {
  const h = useQuery({ queryKey: ['vehicles', 'history', v.id], queryFn: () => get<{ lrs: any[]; trips: any[]; expenses: { total: string; n: number } }>(`/history-summary/vehicle/${v.id}`) });
  return (
    <div className="space-y-5">
      <dl className="divide-y divide-slate-100 text-sm">
        {([
          ['Vehicle number', formatVehicleNo(v.vehicle_number)], ['Type', v.vehicle_type], ['Capacity', v.capacity ? `${v.capacity} ${v.capacity_unit}` : null],
          ['Category', CATEGORY[v.category]], ['Owner', [v.owner_name, v.owner_mobile].filter(Boolean).join(' · ')], ['RC', [v.rc_number, v.rc_expiry && `valid till ${formatDate(v.rc_expiry)}`].filter(Boolean).join(' · ')],
          ['Insurance', [v.insurance_company, v.insurance_policy_no, v.insurance_expiry && `valid till ${formatDate(v.insurance_expiry)}`].filter(Boolean).join(' · ')],
          ['Fitness valid till', v.fitness_expiry && formatDate(v.fitness_expiry)], ['Permit', [v.permit_number, v.permit_expiry && `valid till ${formatDate(v.permit_expiry)}`].filter(Boolean).join(' · ')],
          ['PUC', [v.puc_number, v.puc_expiry && `valid till ${formatDate(v.puc_expiry)}`].filter(Boolean).join(' · ')], ['Notes', v.notes],
        ] as [string, string | null][]).map(([l, val]) => (
          <div key={l} className="grid grid-cols-3 gap-2 py-1.5"><dt className="text-slate-500">{l}</dt><dd className="col-span-2 font-medium">{val || '—'}</dd></div>
        ))}
      </dl>
      <section>
        <h3 className="mb-2 text-sm font-semibold text-navy-900">Trips, LRs & expenses</h3>
        {h.isLoading ? <Spinner /> : h.data && (
          <div className="space-y-3 text-sm">
            <p className="text-slate-600">{h.data.lrs.length} LR(s) · {h.data.trips.length} trip(s) · expenses {formatINR(h.data.expenses.total)} ({h.data.expenses.n} entries)</p>
            <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200">
              {h.data.trips.slice(0, 8).map((t) => (
                <li key={t.id} className="flex justify-between px-3 py-2"><Link className="font-medium text-navy-700 hover:underline" to={`/trips/${t.id}`}>{t.trip_number}</Link><span className="text-xs text-slate-500">{formatDate(t.start_date)} · {t.from_station ?? ''} → {t.to_station ?? ''} · {t.status}</span></li>
              ))}
              {h.data.lrs.slice(0, 12).map((l) => (
                <li key={l.id} className="flex justify-between px-3 py-2"><Link className="font-medium text-navy-700 hover:underline" to={`/lr/${l.id}`}>GR {l.lr_number}</Link><span className="text-xs text-slate-500">{formatDate(l.lr_date)} · {l.delivery_station ?? ''} · {l.status}</span></li>
              ))}
              {!h.data.lrs.length && !h.data.trips.length && <li className="px-3 py-2 text-slate-500">No trips or LRs yet.</li>}
            </ul>
          </div>
        )}
      </section>
    </div>
  );
}

export const vehicleConfig: MasterConfig<Vehicle> = {
  resource: 'vehicles',
  historyTable: 'vehicles',
  title: 'Vehicle Master',
  singular: 'Vehicle',
  subtitle: 'Suggested while typing the vehicle number in an LR. New numbers can still be typed freely.',
  icon: <Truck className="h-6 w-6" />,
  searchPlaceholder: 'Search vehicle number (e.g. RJ 27 GB), owner or type…',
  fields: vehicleFields,
  defaults: { capacity_unit: 'MT', category: 'own' },
  writePermission: 'vehicles.write',
  documentLink: 'vehicle_id',
  rowTitle: (v) => formatVehicleNo(v.vehicle_number),
  rowSubtitle: (v) => (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
      {v.vehicle_type && <span>{v.vehicle_type}</span>}
      {v.owner_name && <span>{v.owner_name}</span>}
      <Badge tone={vehicleDocStatus(v).tone}>{vehicleDocStatus(v).text}</Badge>
    </span>
  ),
  columns: [
    { key: 'vehicle_number', label: 'Vehicle no.', render: (v) => <span className="font-mono font-semibold text-navy-900">{formatVehicleNo(v.vehicle_number)}</span> },
    { key: 'vehicle_type', label: 'Type', render: (v) => v.vehicle_type ?? '—' },
    { key: 'capacity', label: 'Capacity', render: (v) => (v.capacity ? `${formatNumber(v.capacity)} ${v.capacity_unit}` : '—') },
    { key: 'category', label: 'Category', render: (v) => <Badge tone={v.category === 'own' ? 'navy' : 'slate'}>{CATEGORY[v.category]}</Badge> },
    { key: 'owner_name', label: 'Owner', render: (v) => <div>{v.owner_name ?? '—'}{v.owner_mobile && <div className="text-xs text-slate-500">{v.owner_mobile}</div>}</div> },
    { key: 'docs', label: 'Documents', render: (v) => { const s = vehicleDocStatus(v); return <Badge tone={s.tone}>{s.text}</Badge>; } },
  ],
  exportColumns: [
    { key: 'vehicle_number', label: 'Vehicle number' }, { key: 'vehicle_type', label: 'Type' }, { key: 'capacity', label: 'Capacity', type: 'number' },
    { key: 'capacity_unit', label: 'Unit' }, { key: 'category', label: 'Category' }, { key: 'owner_name', label: 'Owner' }, { key: 'owner_mobile', label: 'Owner mobile' },
    { key: 'rc_number', label: 'RC no.' }, { key: 'rc_expiry', label: 'RC valid till', type: 'date' }, { key: 'insurance_company', label: 'Insurance company' },
    { key: 'insurance_policy_no', label: 'Policy no.' }, { key: 'insurance_expiry', label: 'Insurance valid till', type: 'date' },
    { key: 'fitness_expiry', label: 'Fitness valid till', type: 'date' }, { key: 'permit_number', label: 'Permit no.' },
    { key: 'permit_expiry', label: 'Permit valid till', type: 'date' }, { key: 'puc_expiry', label: 'PUC valid till', type: 'date' }, { key: 'notes', label: 'Notes' },
  ],
  duplicateCheck: async (v, editingId) => {
    const r = await get<{ rows: { id: string; vehicle_number: string }[] }>('/m/vehicles', { q: v.vehicle_number, status: 'all', pageSize: 5 });
    const n = normalizeVehicleNo(v.vehicle_number);
    const hit = r.rows.find((x) => x.vehicle_number === n && x.id !== editingId);
    return hit ? `Vehicle ${formatVehicleNo(hit.vehicle_number)} already exists. Saving will fail; edit the existing record instead.` : null;
  },
  detail: (v) => <VehicleDetail v={v} />,
};
