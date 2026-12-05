import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import { FileSpreadsheet } from 'lucide-react';
import { errorMessage, get } from '@/lib/api';
import { exportExcel } from '@/lib/excel';
import { companyFor, companyImages } from '@/lib/settings';
import { formatDate, todayIST } from '@/lib/format';
import { reportDoc } from '@shared/pdf';
import { Card, Input, PageHeader, Select, Spinner } from '@/components/ui';
import { DataTable, DateRange, DocActions, presetRange, type RangePreset } from '@/components/common';
import { PartyFilter } from '@/components/pickers';
import { useDebounced } from '@/features/masters/MasterPage';

interface Report { key: string; title: string; columns: { key: string; label: string; type?: any }[]; rows: any[]; totals?: Record<string, number>; note?: string }

const NEEDS: Record<string, string[]> = {
  lr_register: ['party', 'vehicle', 'station', 'material', 'status'], party_lr: ['party', 'vehicle', 'station'], vehicle_lr: ['vehicle', 'party'],
  material: ['material', 'party'], station: ['station', 'party'], billing: ['party'], collection: ['party'], outstanding: ['party'],
  vendor_payable: [], expenses: ['vehicle'], expense_summary: ['vehicle'], trip_profit: ['vehicle'], vehicle_profit: ['vehicle'],
};

export function Reports() {
  const [sp, setSp] = useSearchParams();
  const key = sp.get('r') ?? 'lr_register';
  const [range, setRange] = useState<{ from: string; to: string; preset: RangePreset }>({ ...presetRange('fy'), preset: 'fy' });
  const [party, setParty] = useState('');
  const [vehicle, setVehicle] = useState('');
  const [station, setStation] = useState('');
  const [material, setMaterial] = useState('');
  const [status, setStatus] = useState('');
  const list = useQuery({ queryKey: ['reports'], queryFn: () => get<{ key: string; title: string; group: string }[]>('/reports') });
  const p = { from: range.from, to: range.to, party_id: party, vehicle: useDebounced(vehicle), station: useDebounced(station), material: useDebounced(material), status };
  const { data, isLoading, error } = useQuery({ queryKey: ['report', key, p], queryFn: () => get<Report>(`/reports/${key}`, p) });
  const needs = NEEDS[key] ?? [];
  const subtitle = range.from ? `${formatDate(range.from)} to ${formatDate(range.to)}` : 'All dates';
  const groups = [...new Set((list.data ?? []).map((r) => r.group))];

  return (
    <div className="space-y-5">
      <PageHeader title="Reports" subtitle="All figures come from recorded transactions. Invoiced ≠ received: each report says which it uses." />
      <Card>
        <div className="flex flex-col gap-3 lg:flex-row lg:flex-wrap lg:items-center">
          <Select className="lg:w-72" value={key} onChange={(e) => setSp({ r: e.target.value })} aria-label="Report">
            {groups.map((g) => <optgroup key={g} label={g}>{list.data!.filter((r) => r.group === g).map((r) => <option key={r.key} value={r.key}>{r.title}</option>)}</optgroup>)}
          </Select>
          <DateRange value={range} onChange={setRange} />
          {needs.includes('party') && <div className="lg:w-56"><PartyFilter label="" onChange={(id) => setParty(id)} /></div>}
          {needs.includes('vehicle') && <Input className="lg:w-40" placeholder="Vehicle" value={vehicle} onChange={(e) => setVehicle(e.target.value)} />}
          {needs.includes('station') && <Input className="lg:w-40" placeholder="Station" value={station} onChange={(e) => setStation(e.target.value)} />}
          {needs.includes('material') && <Input className="lg:w-40" placeholder="Material" value={material} onChange={(e) => setMaterial(e.target.value)} />}
          {needs.includes('status') && <Select className="lg:w-36" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="LR status"><option value="">Active LRs</option><option value="final">Final</option><option value="draft">Draft</option><option value="cancelled">Cancelled</option></Select>}
        </div>
      </Card>
      {error ? <Card><p className="text-red-600">{errorMessage(error)}</p></Card> : isLoading || !data ? <Spinner /> : (
        <Card title={`${data.title} · ${subtitle}`} bodyClassName="p-0" actions={<div className="flex flex-wrap gap-2">
          <DocActions compact fileName={`${data.title} ${todayIST()}`} build={async () => { const co = await companyFor(); return reportDoc(data.title, subtitle, data.columns, data.rows, data.totals, co, data.note, { logo: (await companyImages(co)).logo }); }} />
          <button className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-medium hover:bg-slate-50"
            onClick={() => exportExcel(`${data.title} ${todayIST()}`, [{ name: data.title, columns: data.columns, rows: data.rows, totals: data.totals }]).catch((e) => toast.error(errorMessage(e)))}>
            <FileSpreadsheet className="h-4 w-4" /> Excel</button>
        </div>}>
          <DataTable columns={data.columns} rows={data.rows} totals={data.totals} rowKey={(_r, i) => String(i)} empty="No data for these filters" />
          {data.note && <p className="border-t border-slate-100 p-3 text-xs text-slate-500">{data.note}</p>}
        </Card>
      )}
    </div>
  );
}
