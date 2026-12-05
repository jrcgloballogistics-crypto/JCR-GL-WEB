import { Building2, MapPin, Package, Tags } from 'lucide-react';
import { cleanGstin, GSTIN_RE, stateByName } from '@/lib/india';
import { formatINR } from '@/lib/format';
import type { Destination, ExpenseCategory, Material, Vendor } from '@/lib/types';
import { Badge } from '@/components/ui';
import type { MasterConfig } from '@/features/masters/types';
import { Link } from 'react-router-dom';

export const PACKING_METHODS = ['Loose', 'Bundles', 'Coils', 'Bags', 'Boxes', 'Drums', 'Pallets', 'Crates', 'Jumbo Bags', 'Other'];
export const UNITS = ['MT', 'KG', 'NOS', 'PCS', 'BAGS', 'BOXES', 'LTR', 'CUM', 'SQM'];

export const materialConfig: MasterConfig<Material> = {
  resource: 'materials',
  historyTable: 'materials',
  title: 'Material Master',
  singular: 'Material',
  subtitle: 'Reusable material names, HSN codes and units. Manual entry in the LR always remains available.',
  icon: <Package className="h-6 w-6" />,
  searchPlaceholder: 'Search material, description or HSN code…',
  writePermission: 'materials.write',
  fields: [
    { section: 'Material', name: 'name', label: 'Material name', type: 'text', required: true, wide: true, placeholder: 'e.g. Zinc Ingots' },
    { section: 'Material', name: 'description', label: 'Description', type: 'textarea', wide: true },
    { section: 'Material', name: 'hsn_code', label: 'HSN code', type: 'text', placeholder: '7901', validate: (v) => (/^\d{4,8}$/.test(v) ? undefined : 'HSN is 4–8 digits') },
    { section: 'Material', name: 'default_unit', label: 'Unit', type: 'select', options: UNITS.map((u) => ({ value: u, label: u })) },
    { section: 'Material', name: 'default_packing', label: 'Default packing', type: 'select', options: PACKING_METHODS.map((p) => ({ value: p, label: p })) },
    { section: 'Material', name: 'notes', label: 'Notes', type: 'textarea', wide: true },
  ],
  rowTitle: (m) => m.name,
  rowSubtitle: (m) => [m.hsn_code && `HSN ${m.hsn_code}`, m.default_packing, m.default_unit].filter(Boolean).join(' · '),
  columns: [
    { key: 'name', label: 'Material', render: (m) => <div><span className="font-semibold text-navy-900">{m.name}</span>{m.description && <div className="text-xs text-slate-500">{m.description}</div>}</div> },
    { key: 'hsn_code', label: 'HSN', render: (m) => <span className="font-mono">{m.hsn_code ?? '—'}</span> },
    { key: 'default_unit', label: 'Unit', render: (m) => m.default_unit ?? '—' },
    { key: 'default_packing', label: 'Packing', render: (m) => m.default_packing ?? '—' },
  ],
  exportColumns: [{ key: 'name', label: 'Material' }, { key: 'description', label: 'Description' }, { key: 'hsn_code', label: 'HSN' },
    { key: 'default_unit', label: 'Unit' }, { key: 'default_packing', label: 'Packing' }, { key: 'notes', label: 'Notes' }],
};

export const stationConfig: MasterConfig<Destination> = {
  resource: 'stations',
  historyTable: 'destinations',
  title: 'Station Master',
  singular: 'Station',
  subtitle: 'Loading / delivery stations. Used for From / To autocomplete, with typical distance and transit days.',
  icon: <MapPin className="h-6 w-6" />,
  searchPlaceholder: 'Search station, district or state…',
  writePermission: 'destinations.write',
  derive: (changed, v) => (changed === 'state' ? { state_code: stateByName(v.state)?.code ?? '' } : {}),
  fields: [
    { section: 'Station', name: 'name', label: 'Station name', type: 'text', required: true, placeholder: 'e.g. Hazira' },
    { section: 'Station', name: 'address', label: 'Address / landmark', type: 'textarea', wide: true },
    { section: 'Station', name: 'district', label: 'District', type: 'text' },
    { section: 'Station', name: 'state', label: 'State', type: 'state' },
    { section: 'Station', name: 'state_code', label: 'State code', type: 'text', validate: (v) => (/^\d{2}$/.test(v) ? undefined : '2 digits') },
    { section: 'Station', name: 'pin_code', label: 'PIN code', type: 'text', validate: (v) => (/^\d{6}$/.test(v) ? undefined : '6 digits') },
    { section: 'Typical trip', name: 'default_distance_km', label: 'Distance (KM)', type: 'number' },
    { section: 'Typical trip', name: 'default_transit_days', label: 'Transit days', type: 'number' },
  ],
  rowTitle: (d) => d.name,
  rowSubtitle: (d) => [d.district, d.state, d.default_distance_km && `${d.default_distance_km} km`].filter(Boolean).join(' · '),
  columns: [
    { key: 'name', label: 'Station', render: (d) => <span className="font-semibold text-navy-900">{d.name}</span> },
    { key: 'district', label: 'District / State', render: (d) => [d.district, d.state && `${d.state} (${d.state_code ?? ''})`].filter(Boolean).join(', ') || '—' },
    { key: 'default_distance_km', label: 'Distance', render: (d) => (d.default_distance_km ? `${d.default_distance_km} km` : '—') },
    { key: 'default_transit_days', label: 'Transit', render: (d) => (d.default_transit_days ? `${d.default_transit_days} days` : '—') },
  ],
  exportColumns: [{ key: 'name', label: 'Station' }, { key: 'address', label: 'Address' }, { key: 'district', label: 'District' }, { key: 'state', label: 'State' },
    { key: 'state_code', label: 'State code' }, { key: 'pin_code', label: 'PIN' }, { key: 'default_distance_km', label: 'Distance km', type: 'number' },
    { key: 'default_transit_days', label: 'Transit days', type: 'number' }],
};

export const vendorConfig: MasterConfig<Vendor> = {
  resource: 'vendors',
  historyTable: 'vendors',
  title: 'Vendor Master',
  singular: 'Vendor',
  subtitle: 'Fleet owners, fuel pumps, workshops, tyre dealers and other suppliers you pay.',
  icon: <Building2 className="h-6 w-6" />,
  searchPlaceholder: 'Search vendor, GSTIN, mobile or type…',
  writePermission: 'vendors.write',
  documentLink: 'vendor_id',
  fields: [
    { section: 'Vendor', name: 'name', label: 'Vendor name', type: 'text', required: true, wide: true },
    { section: 'Vendor', name: 'vendor_type', label: 'Type', type: 'select', options: ['Fleet owner / Transporter', 'Fuel pump', 'Workshop / Repair', 'Tyres', 'Spare parts', 'Toll / FASTag', 'Broker', 'Office supplier', 'Other'].map((x) => ({ value: x, label: x })) },
    { section: 'Vendor', name: 'gstin', label: 'GSTIN', type: 'text', upper: true, validate: (v) => (GSTIN_RE.test(cleanGstin(v)) ? undefined : 'Invalid GSTIN') },
    { section: 'Vendor', name: 'pan', label: 'PAN', type: 'text', upper: true },
    { section: 'Vendor', name: 'state', label: 'State', type: 'state' },
    { section: 'Contact', name: 'contact_person', label: 'Contact person', type: 'text' },
    { section: 'Contact', name: 'mobile', label: 'Mobile', type: 'tel' },
    { section: 'Contact', name: 'email', label: 'Email', type: 'email' },
    { section: 'Contact', name: 'address', label: 'Address', type: 'textarea', wide: true },
    { section: 'Accounts', name: 'bank_details', label: 'Bank details (for paying them)', type: 'textarea', wide: true },
    { section: 'Accounts', name: 'opening_balance', label: 'Opening payable (₹)', type: 'number', hint: 'Amount you owed this vendor when you started. Minus (−) if you had paid in advance.' },
    { section: 'Accounts', name: 'opening_balance_date', label: 'As on', type: 'date' },
    { section: 'Accounts', name: 'notes', label: 'Notes', type: 'textarea', wide: true },
  ],
  rowTitle: (v) => v.name,
  rowSubtitle: (v) => [v.vendor_type, v.mobile, v.gstin].filter(Boolean).join(' · '),
  columns: [
    { key: 'name', label: 'Vendor', render: (v) => <span className="font-semibold text-navy-900">{v.name}</span> },
    { key: 'vendor_type', label: 'Type', render: (v) => v.vendor_type ?? '—' },
    { key: 'gstin', label: 'GSTIN', render: (v) => <span className="font-mono text-xs">{v.gstin ?? '—'}</span> },
    { key: 'mobile', label: 'Mobile', render: (v) => v.mobile ?? '—' },
    { key: 'ledger', label: 'Ledger', render: (v) => <Link className="text-sm font-medium text-navy-700 hover:underline" to={`/vendors/${v.id}/ledger`}>Open ledger</Link> },
  ],
  exportColumns: [{ key: 'name', label: 'Vendor' }, { key: 'vendor_type', label: 'Type' }, { key: 'gstin', label: 'GSTIN' }, { key: 'pan', label: 'PAN' },
    { key: 'state', label: 'State' }, { key: 'contact_person', label: 'Contact' }, { key: 'mobile', label: 'Mobile' }, { key: 'email', label: 'Email' },
    { key: 'address', label: 'Address' }, { key: 'opening_balance', label: 'Opening payable', type: 'money' }, { key: 'notes', label: 'Notes' }],
  detail: (v) => (
    <div className="space-y-2 text-sm">
      <p><Link className="font-medium text-navy-700 hover:underline" to={`/vendors/${v.id}/ledger`}>Open vendor ledger →</Link></p>
      <p className="text-slate-600">{v.address}</p>
      <p className="text-slate-600">{v.bank_details}</p>
      {Number(v.opening_balance) !== 0 && <p>Opening payable: {formatINR(v.opening_balance)}</p>}
    </div>
  ),
};

export const expenseCategoryConfig: MasterConfig<ExpenseCategory> = {
  resource: 'expense_categories',
  historyTable: 'expense_categories',
  title: 'Expense Categories',
  singular: 'Category',
  subtitle: 'Categories used when recording expenses.',
  icon: <Tags className="h-6 w-6" />,
  searchPlaceholder: 'Search category…',
  writePermission: 'settings.write',
  defaults: { applies_to: 'any' },
  fields: [
    { section: 'Category', name: 'name', label: 'Name', type: 'text', required: true },
    { section: 'Category', name: 'applies_to', label: 'Usually linked to', type: 'select', required: true,
      options: [{ value: 'any', label: 'Anything' }, { value: 'trip', label: 'A trip' }, { value: 'vehicle', label: 'A vehicle' }, { value: 'office', label: 'Office / general' }] },
  ],
  rowTitle: (c) => c.name,
  columns: [
    { key: 'name', label: 'Category', render: (c) => <span className="font-medium">{c.name}</span> },
    { key: 'applies_to', label: 'Usually for', render: (c) => <Badge>{c.applies_to}</Badge> },
  ],
  exportColumns: [{ key: 'name', label: 'Category' }, { key: 'applies_to', label: 'Usually for' }],
};
