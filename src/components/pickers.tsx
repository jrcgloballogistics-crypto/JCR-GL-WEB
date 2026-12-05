import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { get } from '@/lib/api';
import { formatVehicleNo, normalizeVehicleNo } from '@/lib/india';
import type { Destination, Driver, ExpenseCategory, Material, Party, Vehicle, Vendor } from '@/lib/types';
import { Combobox } from './Combobox';
import { Select } from './ui';
import { MasterForm } from '@/features/masters/MasterForm';
import { partyConfig } from '@/features/parties/partyConfig';
import { vehicleConfig } from '@/features/vehicles/vehicleConfig';
import { driverConfig } from '@/features/drivers/driverConfig';
import { materialConfig, stationConfig, vendorConfig } from '@/features/materials/materialConfig';

const list = <T,>(resource: string, q: string, extra: Record<string, string> = {}) =>
  get<{ rows: T[] }>(`/m/${resource}`, { q, pageSize: 15, ...extra }).then((r) => r.rows);

/** Party search with inline "+ Add new party" (opens the full Party form prefilled with the typed name). */
export function PartyPicker({ value, onChange, placeholder, type, invalid }: {
  value: string; onChange: (p: Party | null, text: string) => void; placeholder?: string; type?: 'consignor' | 'consignee'; invalid?: boolean;
}) {
  const [adding, setAdding] = useState<string | null>(null);
  return (
    <>
      <Combobox<Party>
        value={value}
        invalid={invalid}
        allowFreeText
        placeholder={placeholder ?? 'Search party by name / GSTIN / mobile'}
        onTextChange={(t) => onChange(null, t)}
        onSelect={(o) => o && onChange(o.data, o.data.name)}
        search={async (q) => (await list<Party>('parties', q, type ? { party_type: type } : {})).map((p) => ({
          id: p.id, label: p.name, sublabel: [p.gstin, p.city, p.state].filter(Boolean).join(' · '), data: p,
        }))}
        onCreate={(t) => setAdding(t)}
        createLabel="Add new party"
      />
      <MasterForm config={partyConfig} open={adding !== null} initial={{ name: adding ?? '', party_type: type ?? 'both' }}
        onClose={() => setAdding(null)} onSaved={(p) => onChange(p, p.name)} />
    </>
  );
}

/** Vehicle number: typed freely; suggestions from Vehicle Master; can be saved to master inline. */
export function VehicleInput({ value, onChange, invalid }: { value: string; onChange: (v: Vehicle | null, text: string) => void; invalid?: boolean }) {
  const [adding, setAdding] = useState<string | null>(null);
  return (
    <>
      <Combobox<Vehicle>
        value={value}
        invalid={invalid}
        allowFreeText
        placeholder="e.g. RJ27GB7723"
        onTextChange={(t) => onChange(null, t.toUpperCase())}
        onSelect={(o) => o && onChange(o.data, formatVehicleNo(o.data.vehicle_number))}
        search={async (q) => (await list<Vehicle>('vehicles', q)).map((v) => ({
          id: v.id, label: formatVehicleNo(v.vehicle_number), sublabel: [v.vehicle_type, v.owner_name].filter(Boolean).join(' · '), data: v,
        }))}
        onCreate={(t) => setAdding(normalizeVehicleNo(t))}
        createLabel="Save to Vehicle Master"
      />
      <MasterForm config={vehicleConfig} open={adding !== null} initial={{ vehicle_number: adding ?? '' }}
        onClose={() => setAdding(null)} onSaved={(v) => onChange(v, formatVehicleNo(v.vehicle_number))} />
    </>
  );
}

export function DriverPicker({ value, onChange }: { value: string; onChange: (d: Driver | null, text: string) => void }) {
  const [adding, setAdding] = useState<string | null>(null);
  return (
    <>
      <Combobox<Driver>
        value={value}
        allowFreeText
        placeholder="Driver name (optional)"
        onTextChange={(t) => onChange(null, t)}
        onSelect={(o) => o && onChange(o.data, o.data.name)}
        search={async (q) => (await list<Driver>('drivers', q)).map((d) => ({ id: d.id, label: d.name, sublabel: [d.mobile, d.licence_number].filter(Boolean).join(' · '), data: d }))}
        onCreate={(t) => setAdding(t)}
        createLabel="Add new driver"
      />
      <MasterForm config={driverConfig} open={adding !== null} initial={{ name: adding ?? '' }} onClose={() => setAdding(null)} onSaved={(d) => onChange(d, d.name)} />
    </>
  );
}

export function StationInput({ value, onChange, placeholder, invalid }: { value: string; onChange: (s: Destination | null, text: string) => void; placeholder?: string; invalid?: boolean }) {
  const [adding, setAdding] = useState<string | null>(null);
  return (
    <>
      <Combobox<Destination>
        value={value}
        invalid={invalid}
        allowFreeText
        placeholder={placeholder ?? 'Station'}
        onTextChange={(t) => onChange(null, t)}
        onSelect={(o) => o && onChange(o.data, o.data.name)}
        search={async (q) => (await list<Destination>('stations', q)).map((s) => ({ id: s.id, label: s.name, sublabel: [s.district, s.state].filter(Boolean).join(', '), data: s }))}
        onCreate={(t) => setAdding(t)}
        createLabel="Save as station"
      />
      <MasterForm config={stationConfig} open={adding !== null} initial={{ name: adding ?? '' }} onClose={() => setAdding(null)} onSaved={(s) => onChange(s, s.name)} />
    </>
  );
}

export function MaterialInput({ value, onChange }: { value: string; onChange: (m: Material | null, text: string) => void }) {
  const [adding, setAdding] = useState<string | null>(null);
  return (
    <>
      <Combobox<Material>
        value={value}
        allowFreeText
        placeholder="Material description"
        onTextChange={(t) => onChange(null, t)}
        onSelect={(o) => o && onChange(o.data, o.data.name)}
        search={async (q) => (await list<Material>('materials', q)).map((m) => ({ id: m.id, label: m.name, sublabel: [m.hsn_code && `HSN ${m.hsn_code}`, m.default_unit].filter(Boolean).join(' · '), data: m }))}
        onCreate={(t) => setAdding(t)}
        createLabel="Save to Material Master"
      />
      <MasterForm config={materialConfig} open={adding !== null} initial={{ name: adding ?? '' }} onClose={() => setAdding(null)} onSaved={(m) => onChange(m, m.name)} />
    </>
  );
}

export function VendorPicker({ value, onChange, invalid }: { value: string; onChange: (v: Vendor | null, text: string) => void; invalid?: boolean }) {
  const [adding, setAdding] = useState<string | null>(null);
  return (
    <>
      <Combobox<Vendor>
        value={value}
        invalid={invalid}
        placeholder="Search vendor"
        onTextChange={(t) => onChange(null, t)}
        onSelect={(o) => onChange(o?.data ?? null, o?.data.name ?? '')}
        search={async (q) => (await list<Vendor>('vendors', q)).map((v) => ({ id: v.id, label: v.name, sublabel: [v.vendor_type, v.mobile].filter(Boolean).join(' · '), data: v }))}
        onCreate={(t) => setAdding(t)}
        createLabel="Add new vendor"
      />
      <MasterForm config={vendorConfig} open={adding !== null} initial={{ name: adding ?? '' }} onClose={() => setAdding(null)} onSaved={(v) => onChange(v, v.name)} />
    </>
  );
}

export function useCategories() {
  return useQuery({ queryKey: ['expense_categories', 'all'], queryFn: () => list<ExpenseCategory>('expense_categories', '', { pageSize: '200' }), staleTime: 60_000 });
}

export function CategorySelect({ value, onChange, invalid }: { value: string; onChange: (id: string) => void; invalid?: boolean }) {
  const { data } = useCategories();
  return (
    <Select value={value} invalid={invalid} onChange={(e) => onChange(e.target.value)} aria-label="Category">
      <option value="">— Select category —</option>
      {data?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
    </Select>
  );
}

/** Simple party <select>-like search that only returns the chosen party (for filters / billing). */
export function PartyFilter({ label, onChange, placeholder = 'All parties' }: { label: string; onChange: (id: string, name: string) => void; placeholder?: string }) {
  const [text, setText] = useState(label);
  return (
    <Combobox<Party>
      value={text}
      placeholder={placeholder}
      onTextChange={(t) => { setText(t); if (!t) onChange('', ''); }}
      onSelect={(o) => { if (o) { setText(o.data.name); onChange(o.data.id, o.data.name); } }}
      search={async (q) => (await list<Party>('parties', q)).map((p) => ({ id: p.id, label: p.name, sublabel: p.gstin ?? undefined, data: p }))}
    />
  );
}
