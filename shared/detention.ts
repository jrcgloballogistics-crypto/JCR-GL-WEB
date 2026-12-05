/**
 * Detention (vehicle waiting at the unloading point) calculation.
 * One function used by the invoice form, the server (which re-checks every claim) and the PDF.
 *
 *   total waiting      = unloading time − reporting time
 *   over free time     = total − free hours
 *   grace              = if the wait exceeds free time by no more than the grace hours, nothing is charged
 *   chargeable hours   = over free time, rounded UP to whole hours
 *   minimum            = if anything is chargeable but less than the minimum, the minimum is charged
 *   per hour           = chargeable hours × hourly rate
 *   per day            = chargeable hours ÷ 24, rounded UP to whole days × daily rate
 *
 * Example: reported 10 Nov 10:00, unloaded 12 Nov 16:00, 24 free hours
 *   → total 54 h, chargeable 30 h; per day: 2 days; per hour: 30 hours.
 */
import { round2 } from './money.js';

export type DetentionBasis = 'hour' | 'day';

export interface DetentionRules {
  free_hours: number;
  grace_hours: number;
  min_hours: number;
  basis: DetentionBasis;
  rate_per_hour: number;
  rate_per_day: number;
}

export interface DetentionResult {
  total_hours: number;       // exact waiting time, 2 decimals
  free_hours: number;
  chargeable_hours: number;  // whole hours actually charged (after grace / minimum)
  basis: DetentionBasis;
  units: number;             // hours or days charged
  rate: number;              // rate per unit
  amount: number;            // units × rate
}

const n = (v: unknown, d = 0) => {
  const x = typeof v === 'string' ? Number(v) : (v as number);
  return Number.isFinite(x) ? x : d;
};

/** Rules from the company settings row (missing values = safe defaults: 24 free hours, no charge). */
export function detentionRules(s: Record<string, unknown> | null | undefined): DetentionRules {
  return {
    free_hours: n(s?.detention_free_hours, 24),
    grace_hours: n(s?.detention_grace_hours, 0),
    min_hours: n(s?.detention_min_hours, 0),
    basis: s?.detention_basis === 'hour' ? 'hour' : 'day',
    rate_per_hour: n(s?.detention_rate_per_hour, 0),
    rate_per_day: n(s?.detention_rate_per_day, 0),
  };
}

/** Waiting time in hours between two date-times (ISO strings); null if either is missing/invalid. */
export function waitingHours(reportingAt?: string | null, unloadingAt?: string | null): number | null {
  if (!reportingAt || !unloadingAt) return null;
  const a = Date.parse(reportingAt), b = Date.parse(unloadingAt);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return round2((b - a) / 3_600_000);
}

export function computeDetention(reportingAt: string | null | undefined, unloadingAt: string | null | undefined, rules: DetentionRules): DetentionResult | null {
  const total = waitingHours(reportingAt, unloadingAt);
  if (total === null) return null;
  if (total < 0) throw new Error('Unloading date/time cannot be earlier than reporting date/time');
  const over = Math.max(0, total - rules.free_hours);
  let chargeable = over <= 0 || over <= rules.grace_hours ? 0 : Math.ceil(round2(over));
  if (chargeable > 0 && chargeable < rules.min_hours) chargeable = Math.ceil(rules.min_hours);
  const units = rules.basis === 'day' ? Math.ceil(chargeable / 24) : chargeable;
  const rate = rules.basis === 'day' ? rules.rate_per_day : rules.rate_per_hour;
  return { total_hours: total, free_hours: rules.free_hours, chargeable_hours: chargeable, basis: rules.basis, units, rate, amount: round2(units * rate) };
}

/** "54 h (2 days 6 h)" style text for screens and PDFs. */
export function hoursText(h: number | null | undefined): string {
  if (h === null || h === undefined || !Number.isFinite(Number(h))) return '—';
  const v = Number(h);
  const whole = Math.floor(v);
  const mins = Math.round((v - whole) * 60);
  const base = mins ? `${whole} h ${mins} min` : `${whole} h`;
  if (v < 24) return base;
  const d = Math.floor(whole / 24), r = whole % 24;
  return `${base} (${d} day${d === 1 ? '' : 's'}${r ? ` ${r} h` : ''})`;
}

export function detentionDescription(lrNumber: string | null | undefined, r: Pick<DetentionResult, 'chargeable_hours' | 'basis' | 'units' | 'rate'>): string {
  const what = r.basis === 'day' ? `${r.units} day${r.units === 1 ? '' : 's'}` : `${r.units} hour${r.units === 1 ? '' : 's'}`;
  return `Detention charges${lrNumber ? ` – LR ${lrNumber}` : ''}: ${what} @ ₹${r.rate}/${r.basis}`;
}
