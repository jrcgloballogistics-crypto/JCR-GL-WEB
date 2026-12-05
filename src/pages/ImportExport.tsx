import { useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import clsx from 'clsx';
import { CheckCircle2, Download, FileSpreadsheet, Upload, Wand2 } from 'lucide-react';
import { errorMessage, get, post } from '@/lib/api';
import { exportExcel, readWorkbook, type SheetData } from '@/lib/excel';
import { todayIST } from '@/lib/format';
import { Badge, Button, Card, Field, PageHeader, Select, Spinner } from '@/components/ui';
import { partyConfig } from '@/features/parties/partyConfig';
import { vehicleConfig } from '@/features/vehicles/vehicleConfig';
import { driverConfig } from '@/features/drivers/driverConfig';
import { materialConfig, stationConfig, vendorConfig } from '@/features/materials/materialConfig';

type Entity = 'parties' | 'vehicles' | 'drivers' | 'materials' | 'stations' | 'vendors';
const ENTITY_FIELDS: Record<Entity, string[]> = {
  parties: ['name', 'party_type', 'gstin', 'pan', 'address', 'city', 'district', 'state', 'state_code', 'pin_code', 'contact_person', 'mobile', 'alt_mobile', 'email', 'billing_address', 'notes', 'opening_balance'],
  vehicles: ['vehicle_number', 'vehicle_type', 'capacity', 'capacity_unit', 'category', 'owner_name', 'owner_mobile', 'rc_number', 'insurance_company', 'insurance_policy_no', 'insurance_expiry', 'fitness_expiry', 'permit_number', 'permit_expiry', 'puc_expiry', 'notes'],
  drivers: ['name', 'mobile', 'alt_mobile', 'licence_number', 'licence_expiry', 'address', 'emergency_contact_name', 'emergency_contact_number', 'notes'],
  materials: ['name', 'description', 'hsn_code', 'default_packing', 'default_unit', 'notes'],
  stations: ['name', 'address', 'district', 'state', 'pin_code', 'default_distance_km', 'default_transit_days'],
  vendors: ['name', 'vendor_type', 'gstin', 'pan', 'state', 'mobile', 'contact_person', 'email', 'address', 'notes', 'opening_balance'],
};
const REQUIRED: Record<Entity, string> = { parties: 'name', vehicles: 'vehicle_number', drivers: 'name', materials: 'name', stations: 'name', vendors: 'name' };
const label = (f: string) => f.replace(/_/g, ' ');
const ALIASES: Record<string, string[]> = {
  name: ['name', 'party', 'party name', 'consignor', 'consignee', 'driver', 'material', 'station', 'vendor'],
  vehicle_number: ['vehicle', 'vehicle no', 'vehicle number', 'truck no', 'lorry no'],
  gstin: ['gstin', 'gst', 'gst no', 'gstin/uin'], mobile: ['mobile', 'phone', 'contact', 'mobile no'], address: ['address', 'address 1'],
  pin_code: ['pin', 'pincode', 'pin code'], licence_number: ['licence', 'license', 'dl no', 'licence no'], hsn_code: ['hsn', 'hsn code'],
};

interface RowResult { row: number; status: 'ok' | 'duplicate' | 'error'; messages: string[]; warnings: string[]; values: Record<string, unknown> }

export function ImportExport() {
  const qc = useQueryClient();
  const [entity, setEntity] = useState<Entity>('parties');
  const [file, setFile] = useState<File | null>(null);
  const [sheets, setSheets] = useState<SheetData[]>([]);
  const [sheetIdx, setSheetIdx] = useState(0);
  const [headerRow, setHeaderRow] = useState(1);
  const [map, setMap] = useState<Record<string, string>>({});
  const [address2, setAddress2] = useState('');
  const [results, setResults] = useState<RowResult[] | null>(null);
  const [filter, setFilter] = useState<'all' | 'ok' | 'duplicate' | 'error'>('all');
  const [busy, setBusy] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const sheet = sheets[sheetIdx];
  const header = useMemo(() => (sheet?.rows[headerRow - 1] ?? []).map((h, i) => String(h ?? '').trim() || `Column ${String.fromCharCode(65 + i)}`), [sheet, headerRow]);
  const dataRows = useMemo(() => (sheet?.rows ?? []).slice(headerRow).filter((r) => r.some((c) => String(c ?? '').trim() !== '')), [sheet, headerRow]);

  function autoMap(h: string[], ent: Entity) {
    const m: Record<string, string> = {};
    for (const f of ENTITY_FIELDS[ent]) {
      const names = [label(f), ...(ALIASES[f] ?? [])];
      const idx = h.findIndex((x) => names.some((n) => x.toLowerCase().replace(/[:.]/g, '').trim() === n));
      if (idx >= 0) m[f] = String(idx);
    }
    setMap(m);
  }

  async function onFile(f: File) {
    setFile(f); setResults(null); setDone(null);
    try {
      const s = await readWorkbook(f);
      setSheets(s); setSheetIdx(0); setHeaderRow(1);
      autoMap((s[0]?.rows[0] ?? []).map((x) => String(x ?? '')), entity);
    } catch (e) { toast.error(errorMessage(e)); setSheets([]); }
  }

  /** Preset for the LR workbook layout → Sheet2 (B = vehicle no.; C name, D+E address, F GSTIN), header in row 2. */
  function sscrPreset() {
    const i = sheets.findIndex((s) => s.name.toLowerCase() === 'sheet2');
    if (i < 0) return toast.error('This workbook has no "Sheet2"');
    setSheetIdx(i); setHeaderRow(2); setResults(null);
    if (entity === 'vehicles') { setMap({ vehicle_number: '1' }); setAddress2(''); }
    else { setEntity('parties'); setMap({ name: '2', address: '3', gstin: '5' }); setAddress2('4'); }
    toast.success('LR workbook layout applied. Check the preview.');
  }

  function buildRows() {
    return dataRows.map((r) => {
      const o: Record<string, string> = {};
      for (const [f, col] of Object.entries(map)) if (col !== '') o[f] = String(r[Number(col)] ?? '').trim();
      if (address2 !== '' && map.address !== undefined) o.address = [o.address, String(r[Number(address2)] ?? '').trim()].filter(Boolean).join(', ');
      return o;
    }).filter((o) => Object.values(o).some((v) => v));
  }

  async function validate() {
    if (map[REQUIRED[entity]] === undefined || map[REQUIRED[entity]] === '') return toast.error(`Map the "${label(REQUIRED[entity])}" column first`);
    const rows = buildRows();
    if (!rows.length) return toast.error('No data rows found under the header row');
    setBusy('validate');
    try { const r = await post<{ results: RowResult[] }>(`/import/${entity}/validate`, { rows }); setResults(r.results); setFilter('all'); setDone(null); }
    catch (e) { toast.error(errorMessage(e)); } finally { setBusy(null); }
  }

  async function commit() {
    setBusy('commit');
    try {
      const r = await post<{ saved: number; results: RowResult[] }>(`/import/${entity}/commit`, { rows: buildRows() });
      setResults(r.results);
      setDone(`${r.saved} new ${entity} imported. Duplicates and rows with errors were skipped; nothing existing was changed. A safety snapshot was saved first (Backup page).`);
      qc.invalidateQueries();
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(null); }
  }

  function errorReport() {
    if (!results) return;
    const bad = results.filter((r) => r.status !== 'ok' || r.warnings.length);
    exportExcel(`Import check ${entity} ${todayIST()}`, [{ name: 'Rows to check', columns: [
      { key: 'row', label: 'Row in file', type: 'number' }, { key: 'status', label: 'Result' }, { key: 'problem', label: 'Problem' }, { key: 'warning', label: 'Warning' },
      ...ENTITY_FIELDS[entity].map((f) => ({ key: f, label: label(f) })),
    ], rows: bad.map((r) => ({ row: r.row + headerRow, status: r.status, problem: r.messages.join('; '), warning: r.warnings.join('; '), ...r.values })) }]).catch((e) => toast.error(errorMessage(e)));
  }

  const counts = results ? { ok: results.filter((r) => r.status === 'ok').length, duplicate: results.filter((r) => r.status === 'duplicate').length, error: results.filter((r) => r.status === 'error').length } : null;
  const shown = (results ?? []).filter((r) => filter === 'all' || r.status === filter);

  return (
    <div className="space-y-5">
      <PageHeader title="Import / Export" subtitle="Bring existing masters in from Excel (preview first, nothing is overwritten) and export any register to Excel." />

      <Card title="1. Choose what to import and the file">
        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          <Field label="Import into">
            <Select value={entity} onChange={(e) => { const en = e.target.value as Entity; setEntity(en); setResults(null); autoMap(header, en); }}>
              <option value="parties">Party Master</option><option value="vehicles">Vehicle Master</option><option value="drivers">Driver Master</option>
              <option value="materials">Material Master</option><option value="stations">Station Master</option><option value="vendors">Vendor Master</option>
            </Select>
          </Field>
          <Field label="Excel / CSV file" hint="XLSX, XLSM, XLS or CSV. Macros are never run. Password-protected files must be saved without a password first." className="md:col-span-2">
            <input type="file" className="input" accept=".xlsx,.xlsm,.xls,.csv" onChange={(e) => e.target.files?.[0] && onFile(e.target.files[0])} />
          </Field>
        </div>
        {sheets.length > 0 && (
          <div className="mt-4 flex flex-wrap items-end gap-4">
            <Field label="Sheet"><Select value={sheetIdx} onChange={(e) => { setSheetIdx(Number(e.target.value)); setResults(null); }}>{sheets.map((s, i) => <option key={s.name} value={i}>{s.name} ({s.rows.length} rows)</option>)}</Select></Field>
            <Field label="Header row number"><input className="input w-24" type="number" min={1} value={headerRow} onChange={(e) => { setHeaderRow(Math.max(1, Number(e.target.value))); setResults(null); }} /></Field>
            <Button variant="secondary" icon={<Wand2 className="h-4 w-4" />} onClick={sscrPreset}>Use LR workbook layout (Sheet2)</Button>
            <span className="text-xs text-slate-500">{file?.name} · {dataRows.length} data rows</span>
          </div>
        )}
      </Card>

      {sheets.length > 0 && (
        <Card title="2. Match columns" actions={<Button variant="ghost" size="sm" onClick={() => autoMap(header, entity)}>Auto-match again</Button>}>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {ENTITY_FIELDS[entity].map((f) => (
              <Field key={f} label={label(f)} required={f === REQUIRED[entity]}>
                <Select value={map[f] ?? ''} onChange={(e) => { setMap({ ...map, [f]: e.target.value }); setResults(null); }}>
                  <option value="">— not imported —</option>
                  {header.map((h, i) => <option key={i} value={i}>{String.fromCharCode(65 + i)}: {h}</option>)}
                </Select>
              </Field>
            ))}
            {map.address !== undefined && map.address !== '' && (
              <Field label="address line 2 (joined)"><Select value={address2} onChange={(e) => { setAddress2(e.target.value); setResults(null); }}><option value="">— none —</option>{header.map((h, i) => <option key={i} value={i}>{String.fromCharCode(65 + i)}: {h}</option>)}</Select></Field>
            )}
          </div>
          <div className="mt-4"><Button loading={busy === 'validate'} onClick={validate}>Check rows (nothing is saved yet)</Button></div>
        </Card>
      )}

      {results && counts && (
        <Card title="3. Preview & import" actions={<div className="flex gap-2">
          <Button variant="outline" size="sm" icon={<Download className="h-4 w-4" />} onClick={errorReport}>Download rows to check (Excel)</Button>
          <Button size="sm" icon={<Upload className="h-4 w-4" />} loading={busy === 'commit'} disabled={!counts.ok || !!done} onClick={commit}>Import {counts.ok} clean row(s)</Button>
        </div>}>
          {done && <p className="mb-3 flex items-center gap-2 rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800"><CheckCircle2 className="h-4 w-4" /> {done}</p>}
          <div className="mb-3 flex flex-wrap gap-2 text-sm">
            {(['all', 'ok', 'duplicate', 'error'] as const).map((k) => (
              <button key={k} onClick={() => setFilter(k)} className={clsx('rounded-full px-3 py-1 ring-1', filter === k ? 'bg-navy-800 text-white ring-navy-800' : 'ring-slate-300')}>
                {k === 'all' ? `All ${results.length}` : k === 'ok' ? `Ready ${counts.ok}` : k === 'duplicate' ? `Duplicates ${counts.duplicate}` : `Errors ${counts.error}`}
              </button>
            ))}
          </div>
          <div className="max-h-[28rem] overflow-auto">
            <table className="min-w-full text-sm">
              <thead className="sticky top-0 bg-slate-50"><tr><th className="th">Row</th><th className="th">Result</th>{ENTITY_FIELDS[entity].filter((f) => map[f]).slice(0, 4).map((f) => <th key={f} className="th">{label(f)}</th>)}<th className="th">Notes</th></tr></thead>
              <tbody className="divide-y divide-slate-100">
                {shown.map((r) => (
                  <tr key={r.row}>
                    <td className="td">{r.row + headerRow}</td>
                    <td className="td"><Badge tone={r.status === 'ok' ? 'green' : r.status === 'duplicate' ? 'amber' : 'red'}>{r.status}</Badge></td>
                    {ENTITY_FIELDS[entity].filter((f) => map[f]).slice(0, 4).map((f) => <td key={f} className="td max-w-xs truncate">{String(r.values[f] ?? '')}</td>)}
                    <td className="td text-xs"><span className="text-red-700">{r.messages.join('; ')}</span>{r.warnings.length > 0 && <span className="block text-amber-700">{r.warnings.join('; ')}</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-3 text-xs text-slate-500">Only “Ready” rows are imported. Existing records are never overwritten. Fix duplicates or errors in Excel and import again, or add them by hand.</p>
        </Card>
      )}

      <ExportAll />
    </div>
  );
}

function ExportAll() {
  const [busy, setBusy] = useState<string | null>(null);
  const masters = [partyConfig, vehicleConfig, driverConfig, materialConfig, stationConfig, vendorConfig] as const;
  async function run(k: string, fn: () => Promise<void>) { setBusy(k); try { await fn(); } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(null); } }
  const reg = (key: string, title: string) => run(key, async () => {
    const r = await get(`/reports/${key}`);
    await exportExcel(`${title} ${todayIST()}`, [{ name: title, columns: r.columns, rows: r.rows, totals: r.totals }]);
  });
  return (
    <Card title="Export to Excel">
      <div className="flex flex-wrap gap-2">
        {masters.map((m) => (
          <Button key={m.resource} variant="outline" size="sm" loading={busy === m.resource} icon={<FileSpreadsheet className="h-4 w-4" />}
            onClick={() => run(m.resource, async () => { const r = await get<{ rows: any[] }>(`/m/${m.resource}`, { status: 'all', pageSize: 1000 }); await exportExcel(`${m.title} ${todayIST()}`, [{ name: m.title, columns: m.exportColumns, rows: r.rows }]); })}>
            {m.title}
          </Button>
        ))}
        {([['lr_register', 'LR register'], ['billing', 'Invoices'], ['collection', 'Receipts'], ['outstanding', 'Outstanding'], ['expenses', 'Expenses'], ['vendor_payable', 'Vendor payables'], ['trip_profit', 'Trips'], ['gst', 'GST summary']] as const).map(([k, t]) => (
          <Button key={k} variant="outline" size="sm" loading={busy === k} icon={<FileSpreadsheet className="h-4 w-4" />} onClick={() => reg(k, t)}>{t}</Button>
        ))}
      </div>
      {busy && <Spinner className="mt-2" />}
      <p className="mt-2 text-xs text-slate-500">Register exports include all dates. Use the Reports page for a date range. For a complete copy of everything, use Backup.</p>
    </Card>
  );
}
