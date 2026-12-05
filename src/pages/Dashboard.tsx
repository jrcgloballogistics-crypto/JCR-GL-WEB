import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import clsx from 'clsx';
import {
  AlertTriangle, BookOpen, Building2, CalendarDays, ClipboardList, FileClock, FilePlus2, FileText, IndianRupee, ReceiptText, Truck, Users, Wallet,
} from 'lucide-react';
import { errorMessage, get } from '@/lib/api';
import { formatDate, formatINR, vehicleFmt } from '@/lib/format';
import { Badge, Button, Card, PageHeader, Spinner, StatCard } from '@/components/ui';
import { DateRange, presetRange, statusTone, type RangePreset } from '@/components/common';
import { AlertList } from './Alerts';

interface Dash {
  kpis: Record<string, number>;
  monthly: { month: string; lrs: number; booked: number; revenue: number; received: number; expenses: number; profit: number }[];
  recent_lrs: any[]; recent_invoices: any[]; recent_payments: any[]; from: string; to: string;
}

// Categorical slots 1-3 (validated together: CVD ΔE 10.4, normal-vision ΔE 27.3 on white).
const REV = '#2a78d6';
const EXP = '#eb6834';
const PROFIT = '#1baf7a';
const INK_MUTED = '#64748b';
const GRID = '#e8ebf0';

const monthLabel = (m: string) => new Date(m + '-01T00:00:00Z').toLocaleString('en-IN', { month: 'short', year: '2-digit', timeZone: 'UTC' });
const monthShort = (m: string) => new Date(m + '-01T00:00:00Z').toLocaleString('en-IN', { month: 'short', timeZone: 'UTC' }).slice(0, 3);
const shortINR = (v: number) => {
  const a = Math.abs(v); const s = v < 0 ? '−' : '';
  if (a >= 1e7) return `${s}₹${+(a / 1e7).toFixed(1)}Cr`;
  if (a >= 1e5) return `${s}₹${+(a / 1e5).toFixed(1)}L`;
  if (a >= 1e3) return `${s}₹${+(a / 1e3).toFixed(a >= 1e4 ? 0 : 1)}k`;
  return `${s}₹${Math.round(a)}`;
};

/** Round axis: 4-6 ticks at 1 / 2 / 2.5 / 5 × 10ⁿ steps, always including zero. */
function niceScale(min: number, max: number) {
  const span = Math.max(1, max - min);
  const raw = span / 4;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? 10 * mag;
  const lo = Math.floor(min / step) * step;
  const hi = Math.max(step, Math.ceil(max / step) * step);
  const ticks: number[] = [];
  for (let t = lo; t <= hi + step / 2; t += step) ticks.push(Math.round(t * 100) / 100);
  return { lo, hi, ticks };
}

/** Grouped bars (invoiced revenue vs expenses) + profit line, one ₹ axis. Hover a month for details. */
function MonthlyChart({ data }: { data: Dash['monthly'] }) {
  const [hover, setHover] = useState<number | null>(null);
  // draw at the real container width so text stays readable on phones (no SVG scaling)
  const box = useRef<HTMLDivElement>(null);
  const [W, setW] = useState(720);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(300, Math.round(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const H = W < 480 ? 220 : 260, padL = 52, padR = 8, padB = 28, padT = 12;
  const values = data.flatMap((d) => [d.revenue, d.expenses, d.profit]);
  const { lo, hi, ticks } = niceScale(Math.min(0, ...values), Math.max(1, ...values));
  const plotW = W - padL - padR, plotH = H - padB - padT;
  const groupW = plotW / Math.max(1, data.length);
  const barW = Math.max(6, Math.min(22, (groupW - 20) / 2));
  const y = (v: number) => padT + plotH - ((v - lo) / (hi - lo)) * plotH;
  const cx = (i: number) => padL + i * groupW + groupW / 2;
  // 4px rounded data-end, square at the baseline (works for negative values too)
  const bar = (x: number, v: number) => {
    const y0 = y(0), y1 = y(v); const h = Math.abs(y0 - y1);
    if (h < 0.5) return '';
    const r = Math.min(4, h, barW / 2); const up = v >= 0; const d = up ? 1 : -1;
    return `M${x},${y0} V${y1 + d * r} Q${x},${y1} ${x + r},${y1} H${x + barW - r} Q${x + barW},${y1} ${x + barW},${y1 + d * r} V${y0} Z`;
  };
  const line = data.map((d, i) => `${i ? 'L' : 'M'}${cx(i)},${y(d.profit)}`).join(' ');

  return (
    <div ref={box} className="relative">
      <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H} className="block max-w-full" role="img" aria-label="Monthly invoiced revenue, expenses and profit" onMouseLeave={() => setHover(null)}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={padL} x2={W - padR} y1={y(t)} y2={y(t)} stroke={t === 0 ? '#cbd2de' : GRID} strokeWidth={1} />
            <text x={padL - 8} y={y(t) + 3.5} textAnchor="end" fontSize="11" fill={INK_MUTED}>{shortINR(t)}</text>
          </g>
        ))}
        {data.map((d, i) => {
          const x0 = cx(i) - barW - 1;
          return (
            <g key={d.month}>
              {hover === i && <rect x={padL + i * groupW + 4} y={padT} width={groupW - 8} height={plotH} rx={6} fill="#f1f4f9" />}
              <path d={bar(x0, d.revenue)} fill={REV} />
              <path d={bar(x0 + barW + 2, d.expenses)} fill={EXP} />
              <text x={cx(i)} y={H - 9} textAnchor="middle" fontSize="11" fill={hover === i ? '#0f1d3d' : INK_MUTED} fontWeight={hover === i ? 600 : 400}>{W < 520 ? monthShort(d.month) : monthLabel(d.month)}</text>
            </g>
          );
        })}
        <path d={line} fill="none" stroke={PROFIT} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
        {data.map((d, i) => <circle key={d.month} cx={cx(i)} cy={y(d.profit)} r={hover === i ? 5 : 4} fill={PROFIT} stroke="#fff" strokeWidth={2} />)}
        {data.map((d, i) => (
          <rect key={d.month} x={padL + i * groupW} y={0} width={groupW} height={H} fill="transparent"
            onMouseEnter={() => setHover(i)} onClick={() => setHover(i)} />
        ))}
      </svg>
      {hover !== null && data[hover] && (
        <div className="pointer-events-none absolute top-2 z-10 w-56 rounded-lg border border-slate-200 bg-white p-3 text-xs shadow-lg"
          style={{ left: `${Math.min(62, Math.max(0, ((cx(hover) + groupW / 2) / W) * 100))}%` }}>
          <p className="mb-1.5 font-semibold text-slate-800">{monthLabel(data[hover].month)} · {data[hover].lrs} LRs</p>
          {([['Invoiced', REV, data[hover].revenue], ['Expenses', EXP, data[hover].expenses], ['Profit', PROFIT, data[hover].profit]] as const).map(([l, c, v]) => (
            <p key={l} className="flex items-center gap-2 py-0.5 text-slate-600">
              <span className="h-2 w-2 rounded-sm" style={{ background: c }} />{l}
              <strong className="ml-auto font-semibold tabular-nums text-slate-900">{formatINR(v)}</strong>
            </p>
          ))}
          <p className="mt-1.5 flex border-t border-slate-100 pt-1.5 text-slate-500">Cash received<span className="ml-auto tabular-nums">{formatINR(data[hover].received)}</span></p>
        </div>
      )}
    </div>
  );
}

function MonthlyTable({ data }: { data: Dash['monthly'] }) {
  return (
    <div className="-mx-5 overflow-x-auto">
      <table className="min-w-full text-sm">
        <thead><tr>{['Month', 'LRs', 'Invoiced', 'Received', 'Expenses', 'Profit'].map((h, i) => <th key={h} className={clsx('th', i > 0 && 'text-right', i === 0 && 'pl-5', i === 5 && 'pr-5')}>{h}</th>)}</tr></thead>
        <tbody className="divide-y divide-slate-100">{data.map((d) => (
          <tr key={d.month} className="tabular-nums">
            <td className="td pl-5">{monthLabel(d.month)}</td><td className="td text-right">{d.lrs}</td><td className="td text-right">{formatINR(d.revenue)}</td>
            <td className="td text-right">{formatINR(d.received)}</td><td className="td text-right">{formatINR(d.expenses)}</td>
            <td className={clsx('td pr-5 text-right font-semibold', d.profit < 0 ? 'text-red-700' : 'text-slate-900')}>{formatINR(d.profit)}</td>
          </tr>
        ))}</tbody>
      </table>
    </div>
  );
}

function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: [T, string][]; onChange: (v: T) => void; label: string }) {
  return (
    <div role="group" aria-label={label} className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5">
      {options.map(([v, l]) => (
        <button key={v} type="button" aria-pressed={value === v} onClick={() => onChange(v)}
          className={clsx('h-7 rounded-md px-2.5 text-xs font-medium transition-colors', value === v ? 'bg-white text-navy-900 shadow-sm ring-1 ring-slate-200' : 'text-slate-500 hover:text-slate-800')}>{l}</button>
      ))}
    </div>
  );
}

function SectionLabel({ children }: { children: ReactNode }) {
  return <h2 className="mb-3 text-xs font-semibold uppercase tracking-[0.08em] text-slate-500">{children}</h2>;
}

function ListRow({ to, title, meta, sub, right }: { to: string; title: ReactNode; meta?: ReactNode; sub?: ReactNode; right: ReactNode }) {
  return (
    <li>
      <Link to={to} className="flex items-center justify-between gap-3 px-5 py-3 transition-colors hover:bg-slate-50">
        <span className="min-w-0">
          <span className="flex items-baseline gap-2">
            <span className="truncate text-sm font-semibold text-slate-900">{title}</span>
            {meta && <span className="shrink-0 text-xs text-slate-500">{meta}</span>}
          </span>
          {sub && <span className="mt-0.5 block truncate text-xs text-slate-500">{sub}</span>}
        </span>
        <span className="shrink-0 text-right text-sm">{right}</span>
      </Link>
    </li>
  );
}

function ListEmpty({ icon, text, action }: { icon: ReactNode; text: string; action?: ReactNode }) {
  return (
    <li className="flex flex-col items-center justify-center gap-2 px-5 py-10 text-center text-sm text-slate-500">
      <span className="rounded-full bg-slate-100 p-2.5 text-slate-400 [&>svg]:h-5 [&>svg]:w-5">{icon}</span>
      {text}{action}
    </li>
  );
}

export function Dashboard() {
  const nav = useNavigate();
  const [range, setRange] = useState<{ from: string; to: string; preset: RangePreset }>({ ...presetRange('this_month'), preset: 'this_month' });
  const [view, setView] = useState<'chart' | 'table'>('chart');
  const { data, isLoading, error } = useQuery({ queryKey: ['dashboard', range.from, range.to], queryFn: () => get<Dash>('/dashboard', { from: range.from, to: range.to }) });
  const k = data?.kpis;
  const sum = (key: 'revenue' | 'expenses' | 'profit') => (data?.monthly ?? []).reduce((s, m) => s + Number(m[key] || 0), 0);

  return (
    <div className="space-y-7">
      <PageHeader title="Dashboard" subtitle="Live figures from your records"
        actions={<DateRange value={range} onChange={(v) => setRange(v.preset === 'all' ? { ...presetRange('fy'), preset: 'fy' } : v)} allowAll={false} />} />

      <div className="-mt-2 flex flex-wrap gap-2">
        <Button icon={<FilePlus2 className="h-4 w-4" />} onClick={() => nav('/lr/new')}>New LR</Button>
        <Button variant="outline" icon={<ReceiptText className="h-4 w-4 text-slate-500" />} onClick={() => nav('/billing/new')}>New invoice</Button>
        <Button variant="outline" icon={<IndianRupee className="h-4 w-4 text-slate-500" />} onClick={() => nav('/payments/new')}>Record payment</Button>
        <Button variant="outline" icon={<Wallet className="h-4 w-4 text-slate-500" />} onClick={() => nav('/expenses')}>Add expense</Button>
        <Button variant="outline" icon={<BookOpen className="h-4 w-4 text-slate-500" />} onClick={() => nav('/ledger')}>Party ledger</Button>
      </div>

      {error ? <Card><p className="text-sm text-red-600">{errorMessage(error)}</p></Card> : isLoading || !k ? (
        <div className="flex justify-center py-16"><Spinner className="h-6 w-6" /></div>
      ) : (
        <>
          <section>
            <SectionLabel>Operations</SectionLabel>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 2xl:grid-cols-6">
              <StatCard label="Total LRs" value={k.total_lr} to="/lr" icon={<ClipboardList />} hint={k.draft_lr ? `${k.draft_lr} draft(s)` : 'All finalised'} />
              <StatCard label="Today's LRs" value={k.today_lr} icon={<CalendarDays />} hint="Booked today" />
              <StatCard label="LRs in period" value={k.period_lr} icon={<FileText />} hint={`${formatDate(data!.from)} – ${formatDate(data!.to)}`} />
              <StatCard label="Pending billing" value={k.pending_billing} to="/lr?billed=no" tone={k.pending_billing ? 'amber' : 'green'} icon={<FileClock />} hint={`${formatINR(k.pending_billing_value)} not invoiced`} />
              <StatCard label="Vehicles" value={k.vehicles} to="/vehicles" icon={<Truck />} hint={`${k.drivers} driver(s)`} />
              <StatCard label="Parties" value={k.parties} to="/parties" icon={<Users />} hint="Active parties" />
            </div>
          </section>

          <section>
            <SectionLabel>Finance</SectionLabel>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 2xl:grid-cols-6">
              <StatCard label="Invoices" value={k.total_invoices} to="/billing" icon={<ReceiptText />} hint={`${k.period_invoices} in period · ${formatINR(k.period_billed)}`} />
              <StatCard label="Outstanding receivable" value={formatINR(k.outstanding)} to="/reports?r=outstanding" tone={k.outstanding > 0 ? 'red' : 'green'} icon={<Wallet />} hint={`${k.pending_payments} invoice(s) · ${k.overdue_invoices} overdue`} />
              <StatCard label="Received in period" value={formatINR(k.period_received)} to="/payments" tone="green" icon={<IndianRupee />} hint={`All time ${formatINR(k.total_received)}`} />
              <StatCard label="Expenses in period" value={formatINR(k.period_expenses)} to="/expenses" tone="amber" icon={<Wallet />} hint="Trip & business expenses" />
              <StatCard label="Payable to vendors" value={formatINR(k.vendor_payable)} to="/vendors/payments" icon={<Building2 />} hint="Unpaid vendor bills" />
              <StatCard label="Pending payments" value={k.pending_payments} to="/reports?r=outstanding" tone={k.pending_payments ? 'amber' : 'green'} icon={<AlertTriangle />} hint="Invoices with balance due" />
            </div>
          </section>

          <div className="grid grid-cols-1 gap-5 xl:grid-cols-3">
            <Card className="flex flex-col xl:col-span-2" title={<>Revenue, expenses &amp; profit <span className="ml-1 font-normal text-slate-500">· last 6 months</span></>}
              actions={<Segmented label="Chart or table" value={view} onChange={setView} options={[['chart', 'Chart'], ['table', 'Table']]} />}>
              <div className="mb-4 grid grid-cols-3 gap-3">
                {([['Invoiced revenue (excl. GST)', REV, sum('revenue')], ['Expenses', EXP, sum('expenses')], ['Profit', PROFIT, sum('profit')]] as const).map(([l, c, v]) => (
                  <div key={l} className="min-w-0">
                    <p className="flex items-center gap-1.5 truncate text-xs text-slate-500"><span className={clsx('h-2.5 w-2.5 shrink-0', l === 'Profit' ? 'rounded-full' : 'rounded-sm')} style={{ background: c }} />{l}</p>
                    <p className={clsx('mt-0.5 truncate text-base font-semibold tabular-nums sm:text-lg', v < 0 ? 'text-red-700' : 'text-navy-900')}>{formatINR(v)}</p>
                  </div>
                ))}
              </div>
              {view === 'chart' ? <MonthlyChart data={data!.monthly} /> : <MonthlyTable data={data!.monthly} />}
            </Card>
            <Card className="flex flex-col" bodyClassName="flex-1" title="Alerts" actions={<Link className="card-link" to="/alerts">View all</Link>}>
              <AlertList limit={5} compact />
            </Card>
          </div>

          <div className="grid grid-cols-1 gap-5 lg:grid-cols-2 xl:grid-cols-3">
            <Card className="flex flex-col" title="Recent LRs" bodyClassName="p-0 flex-1" actions={<Link className="card-link" to="/lr">LR Register</Link>}>
              <ul className="divide-y divide-slate-100">
                {data!.recent_lrs.map((l) => (
                  <ListRow key={l.id} to={`/lr/${l.id}`} title={`GR ${l.lr_number}`} meta={`${formatDate(l.lr_date)} · ${vehicleFmt(l.vehicle_number)}`}
                    sub={`${l.consignor_name ?? '—'} → ${l.delivery_station ?? '—'}`} right={<Badge tone={statusTone(l.status)}>{l.status}</Badge>} />
                ))}
                {!data!.recent_lrs.length && <ListEmpty icon={<ClipboardList />} text="No LRs yet." action={<Link className="card-link" to="/lr/new">Create the first LR</Link>} />}
              </ul>
            </Card>
            <Card className="flex flex-col" title="Recent invoices" bodyClassName="p-0 flex-1" actions={<Link className="card-link" to="/billing">Billing</Link>}>
              <ul className="divide-y divide-slate-100">
                {data!.recent_invoices.map((i) => (
                  <ListRow key={i.id} to={`/billing/${i.id}`} title={i.invoice_number} meta={formatDate(i.invoice_date)} sub={i.party_name}
                    right={<>
                      <span className="block font-semibold tabular-nums text-slate-900">{formatINR(i.grand_total)}</span>
                      {i.status === 'cancelled' ? <Badge tone="red">cancelled</Badge>
                        : Number(i.balance) > 0.009 ? <span className="text-xs text-amber-700">due {formatINR(i.balance)}</span>
                          : <span className="text-xs text-emerald-700">paid</span>}
                    </>} />
                ))}
                {!data!.recent_invoices.length && <ListEmpty icon={<ReceiptText />} text="No invoices yet." />}
              </ul>
            </Card>
            <Card className="flex flex-col lg:col-span-2 xl:col-span-1" title="Payment history" bodyClassName="p-0 flex-1" actions={<Link className="card-link" to="/payments">Receipts</Link>}>
              <ul className="divide-y divide-slate-100">
                {data!.recent_payments.map((p) => (
                  <ListRow key={p.id} to={`/payments/${p.id}`} title={p.party_name} sub={`${formatDate(p.payment_date)} · ${p.mode}${p.receipt_number ? ` · ${p.receipt_number}` : ''}`}
                    right={<span className={clsx('font-semibold tabular-nums', p.status === 'cancelled' ? 'text-slate-400 line-through' : 'text-emerald-700')}>{formatINR(p.amount)}</span>} />
                ))}
                {!data!.recent_payments.length && <ListEmpty icon={<IndianRupee />} text="No payments yet." />}
              </ul>
            </Card>
          </div>
        </>
      )}
    </div>
  );
}
