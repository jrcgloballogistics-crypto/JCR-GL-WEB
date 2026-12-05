// GST state codes (official list used in GSTIN first two digits)
export const STATES: { code: string; name: string }[] = [
  { code: '01', name: 'Jammu and Kashmir' },
  { code: '02', name: 'Himachal Pradesh' },
  { code: '03', name: 'Punjab' },
  { code: '04', name: 'Chandigarh' },
  { code: '05', name: 'Uttarakhand' },
  { code: '06', name: 'Haryana' },
  { code: '07', name: 'Delhi' },
  { code: '08', name: 'Rajasthan' },
  { code: '09', name: 'Uttar Pradesh' },
  { code: '10', name: 'Bihar' },
  { code: '11', name: 'Sikkim' },
  { code: '12', name: 'Arunachal Pradesh' },
  { code: '13', name: 'Nagaland' },
  { code: '14', name: 'Manipur' },
  { code: '15', name: 'Mizoram' },
  { code: '16', name: 'Tripura' },
  { code: '17', name: 'Meghalaya' },
  { code: '18', name: 'Assam' },
  { code: '19', name: 'West Bengal' },
  { code: '20', name: 'Jharkhand' },
  { code: '21', name: 'Odisha' },
  { code: '22', name: 'Chhattisgarh' },
  { code: '23', name: 'Madhya Pradesh' },
  { code: '24', name: 'Gujarat' },
  { code: '26', name: 'Dadra and Nagar Haveli and Daman and Diu' },
  { code: '27', name: 'Maharashtra' },
  { code: '29', name: 'Karnataka' },
  { code: '30', name: 'Goa' },
  { code: '31', name: 'Lakshadweep' },
  { code: '32', name: 'Kerala' },
  { code: '33', name: 'Tamil Nadu' },
  { code: '34', name: 'Puducherry' },
  { code: '35', name: 'Andaman and Nicobar Islands' },
  { code: '36', name: 'Telangana' },
  { code: '37', name: 'Andhra Pradesh' },
  { code: '38', name: 'Ladakh' },
  { code: '97', name: 'Other Territory' },
];

export const stateByCode = (code?: string | null) => STATES.find((s) => s.code === code);
export const stateByName = (name?: string | null) =>
  STATES.find((s) => s.name.toLowerCase() === (name ?? '').trim().toLowerCase());

export const GSTIN_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

/**
 * Cleans GSTIN text the way it appears in the Excel sheet,
 * e.g. "GSTIN/UIN : 27BNLPK2192N1ZE" -> "27BNLPK2192N1ZE".
 */
export function cleanGstin(raw?: string | null): string {
  if (!raw) return '';
  const up = raw.toUpperCase().replace(/GSTIN(\/UIN)?\s*(NO)?\s*[:.-]?/g, '').replace(/[^0-9A-Z]/g, '');
  const m = up.match(/[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][0-9A-Z]Z[0-9A-Z]/);
  return m ? m[0] : up;
}

export const normalizeVehicleNo = (v: string) => v.toUpperCase().replace(/[^A-Z0-9]/g, '');

/** RJ27GB7723 -> RJ 27 GB 7723 for display */
export function formatVehicleNo(v?: string | null): string {
  if (!v) return '';
  const m = v.match(/^([A-Z]{2})(\d{1,2})([A-Z]{0,3})(\d{1,4})$/);
  return m ? [m[1], m[2], m[3], m[4]].filter(Boolean).join(' ') : v;
}

export const MOBILE_RE = /^[6-9]\d{9}$/;
export const PIN_RE = /^\d{6}$/;
