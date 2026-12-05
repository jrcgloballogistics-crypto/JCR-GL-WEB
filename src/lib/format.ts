import { dmy, dmyTime } from '@shared/format';
export { dmy, dmyTime, money, rupees, qtyFmt, vehicleFmt, weight } from '@shared/format';

const TZ = 'Asia/Kolkata';
const inr = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 2, minimumFractionDigits: 2 });
const num = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 3 });

export const formatINR = (v?: number | string | null) => (v === null || v === undefined || v === '' ? '—' : inr.format(Number(v)));
export const formatNumber = (v?: number | string | null) => (v === null || v === undefined || v === '' ? '—' : num.format(Number(v)));
export const formatDate = (d?: string | null) => (d ? dmy(d) : '—');
export const formatDateTime = (ts?: string | null) => (ts ? dmyTime(ts) : '—');

export function timeAgo(ts: string): string {
  const s = Math.round((Date.now() - new Date(ts).getTime()) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 7 * 86400) return `${Math.floor(s / 86400)} d ago`;
  return formatDateTime(ts);
}

/** Today's date in India as yyyy-mm-dd */
export function todayIST(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());
}
export const monthStartIST = () => todayIST().slice(0, 8) + '01';

export function addDays(d: string, n: number): string {
  return new Date(Date.parse(d + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
}

/** Days from today (IST) until a yyyy-mm-dd date; negative = past */
export function daysUntil(d?: string | null): number | null {
  if (!d) return null;
  const a = Date.parse(todayIST() + 'T00:00:00Z');
  const b = Date.parse(d.slice(0, 10) + 'T00:00:00Z');
  return Math.round((b - a) / 86400000);
}

/** Financial year (April–March by default) containing `d`. */
export function financialYear(d = todayIST(), startMonth = 4): { from: string; to: string; label: string } {
  const [y, m] = d.split('-').map(Number);
  const start = m >= startMonth ? y : y - 1;
  const from = `${start}-${String(startMonth).padStart(2, '0')}-01`;
  const endMonth = startMonth === 1 ? 12 : startMonth - 1;
  const endYear = startMonth === 1 ? start : start + 1;
  const last = new Date(Date.UTC(endYear, endMonth, 0)).getUTCDate();
  return { from, to: `${endYear}-${String(endMonth).padStart(2, '0')}-${last}`, label: `FY ${start}-${String((start + 1) % 100).padStart(2, '0')}` };
}
