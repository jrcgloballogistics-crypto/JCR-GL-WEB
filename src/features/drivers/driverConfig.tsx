import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { IdCard } from 'lucide-react';
import { get } from '@/lib/api';
import { formatVehicleNo, MOBILE_RE } from '@/lib/india';
import { daysUntil, formatDate } from '@/lib/format';
import type { Driver } from '@/lib/types';
import { Badge, Spinner } from '@/components/ui';
import type { FieldDef, MasterConfig } from '@/features/masters/types';

const mobile = (v: string) => (MOBILE_RE.test(v.replace(/\D/g, '').slice(-10)) ? undefined : 'Enter a 10-digit mobile number');

export const driverFields: FieldDef[] = [
  { section: 'Driver', name: 'name', label: 'Driver name', type: 'text', required: true },
  { section: 'Driver', name: 'mobile', label: 'Mobile number', type: 'tel', validate: mobile },
  { section: 'Driver', name: 'alt_mobile', label: 'Alternate number', type: 'tel' },
  { section: 'Driver', name: 'assigned_vehicle_id', label: 'Assigned vehicle', type: 'vehicle', hint: 'Optional. Type to search Vehicle Master.' },
  { section: 'Licence', name: 'licence_number', label: 'Driving licence number', type: 'text', upper: true },
  { section: 'Licence', name: 'licence_expiry', label: 'Licence valid till', type: 'date' },
  { section: 'Address & emergency', name: 'address', label: 'Address', type: 'textarea', wide: true },
  { section: 'Address & emergency', name: 'emergency_contact_name', label: 'Emergency contact name', type: 'text' },
  { section: 'Address & emergency', name: 'emergency_contact_number', label: 'Emergency contact number', type: 'tel' },
  { section: 'Other', name: 'notes', label: 'Notes', type: 'textarea', wide: true },
];

export function licenceBadge(d: Pick<Driver, 'licence_expiry'>) {
  const n = daysUntil(d.licence_expiry);
  if (n === null) return null;
  if (n < 0) return <Badge tone="red">Licence expired</Badge>;
  if (n <= 30) return <Badge tone="amber">Licence: {n}d left</Badge>;
  return <Badge tone="green">Licence valid</Badge>;
}

function DriverDetail({ d }: { d: Driver }) {
  const h = useQuery({ queryKey: ['drivers', 'history', d.id], queryFn: () => get<{ lrs: any[]; trips: any[] }>(`/history-summary/driver/${d.id}`) });
  return (
    <div className="space-y-5">
      <dl className="divide-y divide-slate-100 text-sm">
        {([
          ['Name', d.name], ['Mobile', [d.mobile, d.alt_mobile].filter(Boolean).join(' / ')], ['Licence no.', d.licence_number],
          ['Licence valid till', d.licence_expiry && formatDate(d.licence_expiry)],
          ['Assigned vehicle', d.assigned_vehicle && formatVehicleNo(d.assigned_vehicle.vehicle_number)], ['Address', d.address],
          ['Emergency contact', [d.emergency_contact_name, d.emergency_contact_number].filter(Boolean).join(' · ')], ['Notes', d.notes],
        ] as [string, string | null][]).map(([l, val]) => (
          <div key={l} className="grid grid-cols-3 gap-2 py-1.5"><dt className="text-slate-500">{l}</dt><dd className="col-span-2 whitespace-pre-line font-medium">{val || '—'}</dd></div>
        ))}
      </dl>
      <section>
        <h3 className="mb-2 text-sm font-semibold text-navy-900">Trip & LR history</h3>
        {h.isLoading ? <Spinner /> : (
          <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200 text-sm">
            {h.data?.trips.map((t) => (
              <li key={t.id} className="flex justify-between px-3 py-2"><Link className="font-medium text-navy-700 hover:underline" to={`/trips/${t.id}`}>{t.trip_number}</Link><span className="text-xs text-slate-500">{formatDate(t.start_date)} · {formatVehicleNo(t.vehicle_number)} · {t.status}</span></li>
            ))}
            {h.data?.lrs.map((l) => (
              <li key={l.id} className="flex justify-between px-3 py-2"><Link className="font-medium text-navy-700 hover:underline" to={`/lr/${l.id}`}>GR {l.lr_number}</Link><span className="text-xs text-slate-500">{formatDate(l.lr_date)} · {formatVehicleNo(l.vehicle_number)} · {l.delivery_station ?? ''}</span></li>
            ))}
            {!h.data?.lrs.length && !h.data?.trips.length && <li className="px-3 py-2 text-slate-500">No trips or LRs yet.</li>}
          </ul>
        )}
      </section>
    </div>
  );
}

export const driverConfig: MasterConfig<Driver> = {
  resource: 'drivers',
  historyTable: 'drivers',
  title: 'Driver Master',
  singular: 'Driver',
  subtitle: 'Drivers are optional on an LR. Saved drivers can be picked quickly.',
  icon: <IdCard className="h-6 w-6" />,
  searchPlaceholder: 'Search by name, mobile or licence number…',
  fields: driverFields,
  writePermission: 'drivers.write',
  documentLink: 'driver_id',
  displayLabels: (d) => ({ assigned_vehicle_id: d.assigned_vehicle ? formatVehicleNo(d.assigned_vehicle.vehicle_number) : '' }),
  rowTitle: (d) => d.name,
  rowSubtitle: (d) => (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
      {d.mobile && <span>{d.mobile}</span>}
      {d.assigned_vehicle && <span className="font-mono">{formatVehicleNo(d.assigned_vehicle.vehicle_number)}</span>}
      {licenceBadge(d)}
    </span>
  ),
  columns: [
    { key: 'name', label: 'Driver', render: (d) => <span className="font-semibold text-navy-900">{d.name}</span> },
    { key: 'mobile', label: 'Mobile', render: (d) => <div>{d.mobile ?? '—'}{d.alt_mobile && <div className="text-xs text-slate-500">{d.alt_mobile}</div>}</div> },
    { key: 'licence_number', label: 'Licence', render: (d) => <div><span className="font-mono text-xs">{d.licence_number ?? '—'}</span><div>{licenceBadge(d)}</div></div> },
    { key: 'assigned_vehicle', label: 'Vehicle', render: (d) => (d.assigned_vehicle ? <span className="font-mono">{formatVehicleNo(d.assigned_vehicle.vehicle_number)}</span> : '—') },
    { key: 'emergency', label: 'Emergency contact', render: (d) => [d.emergency_contact_name, d.emergency_contact_number].filter(Boolean).join(' · ') || '—' },
  ],
  exportColumns: [
    { key: 'name', label: 'Driver' }, { key: 'mobile', label: 'Mobile' }, { key: 'alt_mobile', label: 'Alternate' }, { key: 'licence_number', label: 'Licence no.' },
    { key: 'licence_expiry', label: 'Licence valid till', type: 'date' }, { key: 'address', label: 'Address' },
    { key: 'emergency_contact_name', label: 'Emergency contact' }, { key: 'emergency_contact_number', label: 'Emergency number' }, { key: 'notes', label: 'Notes' },
  ],
  detail: (d) => <DriverDetail d={d} />,
};
