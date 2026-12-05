/** Money helpers shared by server (authoritative) and browser (live preview). */

export const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
export const num = (v: unknown): number => {
  if (v === null || v === undefined || v === '') return 0;
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

export type TaxType = 'intra' | 'inter' | 'rcm' | 'exempt';

export interface TaxRates { cgst: number; sgst: number; igst: number }

export interface TaxResult {
  taxable: number;
  cgst_rate: number; cgst_amount: number;
  sgst_rate: number; sgst_amount: number;
  igst_rate: number; igst_amount: number;
  round_off: number;
  grand_total: number;
}

/**
 * intra  = same state as SSCR (Rajasthan, 08): CGST + SGST
 * inter  = different state: IGST
 * rcm    = reverse charge: recipient pays GST, invoice shows no tax
 * exempt = no GST
 */
export function computeTax(taxable: number, type: TaxType, rates: TaxRates, roundToRupee = true): TaxResult {
  const t = round2(taxable);
  const r = {
    cgst_rate: type === 'intra' ? rates.cgst : 0,
    sgst_rate: type === 'intra' ? rates.sgst : 0,
    igst_rate: type === 'inter' ? rates.igst : 0,
  };
  const cgst = round2((t * r.cgst_rate) / 100);
  const sgst = round2((t * r.sgst_rate) / 100);
  const igst = round2((t * r.igst_rate) / 100);
  const exact = round2(t + cgst + sgst + igst);
  const grand = roundToRupee ? Math.round(exact) : exact;
  return {
    taxable: t,
    ...r,
    cgst_amount: cgst,
    sgst_amount: sgst,
    igst_amount: igst,
    round_off: round2(grand - exact),
    grand_total: round2(grand),
  };
}

/** Decide intra / inter from the two GST state codes. */
export function taxTypeForStates(companyStateCode?: string | null, partyStateCode?: string | null): TaxType {
  if (!partyStateCode || !companyStateCode) return 'intra';
  return partyStateCode === companyStateCode ? 'intra' : 'inter';
}

const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve',
  'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

function twoDigits(n: number): string {
  if (n < 20) return ONES[n];
  return TENS[Math.floor(n / 10)] + (n % 10 ? ' ' + ONES[n % 10] : '');
}
function threeDigits(n: number): string {
  const h = Math.floor(n / 100);
  const r = n % 100;
  return [h ? ONES[h] + ' Hundred' : '', r ? twoDigits(r) : ''].filter(Boolean).join(' ');
}

/** Indian system: 17700 -> "Rupees Seventeen Thousand Seven Hundred Only" */
export function amountInWords(amount: number): string {
  const neg = amount < 0;
  const a = Math.abs(round2(amount));
  let rupees = Math.floor(a);
  const paise = Math.round((a - rupees) * 100);
  if (rupees === 0 && paise === 0) return 'Rupees Zero Only';
  const parts: string[] = [];
  const crore = Math.floor(rupees / 10000000); rupees %= 10000000;
  const lakh = Math.floor(rupees / 100000); rupees %= 100000;
  const thousand = Math.floor(rupees / 1000); rupees %= 1000;
  if (crore) parts.push((crore >= 100 ? threeDigits(Math.floor(crore / 100)) + ' Hundred ' + (crore % 100 ? twoDigits(crore % 100) : '') : twoDigits(crore)).trim() + ' Crore');
  if (lakh) parts.push(twoDigits(lakh) + ' Lakh');
  if (thousand) parts.push(twoDigits(thousand) + ' Thousand');
  if (rupees) parts.push(threeDigits(rupees));
  let s = 'Rupees ' + (parts.join(' ') || 'Zero');
  if (paise) s += ' and ' + twoDigits(paise) + ' Paise';
  return (neg ? 'Minus ' : '') + s + ' Only';
}

/** Weight conversion for display */
export function toKg(v: number, unit: 'KG' | 'MT') { return unit === 'MT' ? v * 1000 : v; }
export function toMt(v: number, unit: 'KG' | 'MT') { return unit === 'KG' ? v / 1000 : v; }
