/** Indian formats used on screen and in PDFs: ₹1,23,456.00 and DD-MM-YYYY. */
const inr = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const qty = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 3 });

export const money = (v?: number | string | null) => (v === null || v === undefined || v === '' ? '' : inr.format(Number(v)));
export const rupees = (v?: number | string | null) => (v === null || v === undefined || v === '' ? '' : '₹' + inr.format(Number(v)));
export const qtyFmt = (v?: number | string | null) => (v === null || v === undefined || v === '' ? '' : qty.format(Number(v)));

export function dmy(d?: string | null): string {
  if (!d) return '';
  const s = String(d).slice(0, 10);
  const [y, m, day] = s.split('-');
  return day && m && y ? `${day}-${m}-${y}` : s;
}

export function dmyTime(ts?: string | null): string {
  if (!ts) return '';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return String(ts);
  const p = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(d);
  const g = (t: string) => p.find((x) => x.type === t)?.value ?? '';
  return `${g('day')}-${g('month')}-${g('year')} ${g('hour')}:${g('minute')}`;
}

export const weight = (v?: number | string | null, unit?: string | null) => (v === null || v === undefined || v === '' ? '' : `${qtyFmt(v)} ${unit ?? ''}`.trim());

/** RJ27GB7723 -> RJ 27 GB 7723 */
export function vehicleFmt(v?: string | null): string {
  if (!v) return '';
  const m = v.match(/^([A-Z]{2})(\d{1,2})([A-Z]{0,3})(\d{1,4})$/);
  return m ? [m[1], m[2], m[3], m[4]].filter(Boolean).join(' ') : v;
}

export function companyAddress(c: Record<string, any> | null | undefined): string {
  if (!c) return '';
  return [c.address_line1, c.address_line2, c.tehsil ? `Teh. ${c.tehsil}` : null, c.district ? `Distt. ${c.district}` : null,
    [c.state, c.pin_code].filter(Boolean).join(' - ')].filter(Boolean).join(', ');
}
