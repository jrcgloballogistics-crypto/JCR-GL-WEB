import { Hono } from 'hono';
import { z } from 'zod';
import type { Db } from '../db.js';
import { bad, body } from '../http.js';
import { cleanRow, getResource, insertRow } from './masters.js';
import { takeSnapshot } from './backup.js';
import { cleanGstin, GSTIN_RE, normalizeVehicleNo, stateByCode } from '../../shared/india.js';

/**
 * Import is two-step: /validate returns a verdict per row (nothing saved),
 * /commit saves only rows that are still valid and NOT duplicates.
 * Existing records are never overwritten.
 */
export const IMPORT_ENTITIES = {
  parties: { resource: 'parties', fields: ['name', 'party_type', 'gstin', 'pan', 'address', 'city', 'district', 'state', 'state_code', 'pin_code', 'contact_person', 'mobile', 'alt_mobile', 'email', 'billing_address', 'notes', 'opening_balance'] },
  vehicles: { resource: 'vehicles', fields: ['vehicle_number', 'vehicle_type', 'capacity', 'capacity_unit', 'category', 'owner_name', 'owner_mobile', 'rc_number', 'insurance_company', 'insurance_policy_no', 'insurance_expiry', 'fitness_expiry', 'permit_number', 'permit_expiry', 'puc_expiry', 'notes'] },
  drivers: { resource: 'drivers', fields: ['name', 'mobile', 'alt_mobile', 'licence_number', 'licence_expiry', 'address', 'emergency_contact_name', 'emergency_contact_number', 'notes'] },
  materials: { resource: 'materials', fields: ['name', 'description', 'hsn_code', 'default_packing', 'default_unit', 'notes'] },
  stations: { resource: 'stations', fields: ['name', 'address', 'district', 'state', 'pin_code', 'default_distance_km', 'default_transit_days'] },
  vendors: { resource: 'vendors', fields: ['name', 'vendor_type', 'gstin', 'pan', 'state', 'mobile', 'contact_person', 'email', 'address', 'notes', 'opening_balance'] },
} as const;
type Entity = keyof typeof IMPORT_ENTITIES;

export interface RowResult { row: number; status: 'ok' | 'duplicate' | 'error'; messages: string[]; warnings: string[]; values: Record<string, unknown>; existing?: string }

const rowsSchema = z.object({ rows: z.array(z.record(z.unknown())).min(1).max(5000) });

const keyOf = (e: Entity, v: Record<string, unknown>) => {
  if (e === 'vehicles') return String(v.vehicle_number ?? '');
  if (e === 'drivers') return String(v.licence_number ?? v.name ?? '').toUpperCase();
  return String(v.name ?? '').toLowerCase().replace(/\s+/g, ' ').trim() + (e === 'parties' && v.gstin ? '|' + v.gstin : '');
};

async function validateRows(db: Db, entity: Entity, rows: Record<string, unknown>[]): Promise<RowResult[]> {
  const def = IMPORT_ENTITIES[entity];
  const res = getResource(def.resource);
  const seen = new Map<string, number>();
  const out: RowResult[] = [];
  for (const [i, raw] of rows.entries()) {
    const r: RowResult = { row: i + 1, status: 'ok', messages: [], warnings: [], values: {} };
    const input: Record<string, unknown> = {};
    for (const f of def.fields) if (raw[f] !== undefined && raw[f] !== null && String(raw[f]).trim() !== '') input[f] = String(raw[f]).trim();

    // Cleaning rules learned from the SSCR Excel sheet
    if (entity === 'parties' || entity === 'vendors') {
      if (typeof input.name === 'string') input.name = input.name.replace(/^\s*\d{1,3}\s*:\s*/, ''); // "03:KAYAD MINE…" prefix
      if (typeof input.gstin === 'string') {
        const g = cleanGstin(input.gstin);
        if (!g) delete input.gstin;
        else if (!GSTIN_RE.test(g)) r.messages.push(`GSTIN "${input.gstin}" is not valid`);
        else input.gstin = g;
      }
      if (entity === 'parties') {
        input.party_type = ['consignor', 'consignee', 'both'].includes(String(input.party_type ?? '').toLowerCase()) ? String(input.party_type).toLowerCase() : 'both';
        if (!input.gstin) r.warnings.push('No GSTIN');
        if (input.gstin && input.state_code && String(input.gstin).slice(0, 2) !== input.state_code) {
          r.warnings.push(`GSTIN state (${String(input.gstin).slice(0, 2)}) differs from state code ${input.state_code}`);
        }
        if (input.gstin && input.state) {
          const st = stateByCode(String(input.gstin).slice(0, 2));
          if (st && st.name.toLowerCase() !== String(input.state).toLowerCase()) r.warnings.push(`GSTIN is from ${st.name} but state is ${input.state}`);
        }
      }
    }
    if (entity === 'vehicles' && typeof input.vehicle_number === 'string') {
      input.vehicle_number = normalizeVehicleNo(input.vehicle_number);
      if (!/^[A-Z]{2}\d{1,2}[A-Z]{0,3}\d{1,4}$|^\d{2}BH\d{4}[A-Z]{1,2}$/.test(input.vehicle_number as string)) r.warnings.push('Unusual vehicle number format');
      input.capacity_unit = input.capacity_unit === 'KG' ? 'KG' : 'MT';
      input.category = ['own', 'attached', 'market'].includes(String(input.category ?? '').toLowerCase()) ? String(input.category).toLowerCase() : 'own';
    }
    for (const d of ['insurance_expiry', 'fitness_expiry', 'permit_expiry', 'puc_expiry', 'licence_expiry']) {
      if (typeof input[d] === 'string') {
        const m = (input[d] as string).match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
        if (m) input[d] = `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
        else if (!/^\d{4}-\d{2}-\d{2}$/.test(input[d] as string)) r.messages.push(`${d.replace(/_/g, ' ')} "${input[d]}" is not a date (use DD-MM-YYYY)`);
      }
    }

    try {
      r.values = cleanRow(res, input, false);
    } catch (e) {
      r.messages.push((e as Error).message);
      r.values = input;
    }
    if (entity === 'parties' && r.values.pin_code && !/^\d{6}$/.test(String(r.values.pin_code))) r.messages.push('PIN code must be 6 digits');

    const key = keyOf(entity, r.values);
    if (key && seen.has(key)) {
      r.status = 'duplicate';
      r.messages.push(`Same as row ${seen.get(key)} in this file`);
    } else if (key) seen.set(key, r.row);

    if (r.status === 'ok' && !r.messages.length) {
      let ex: Record<string, unknown> | null = null;
      if (entity === 'parties') ex = await db.one(`select name, gstin from parties where lower(regexp_replace(name, '\\s+', ' ', 'g')) = lower($1) or ($2::text is not null and gstin = $2) limit 1`, [r.values.name, r.values.gstin ?? null]);
      else if (entity === 'vehicles') ex = await db.one(`select vehicle_number as name from vehicles where vehicle_number = $1`, [r.values.vehicle_number]);
      else if (entity === 'drivers') ex = await db.one(`select name from drivers where (licence_number is not null and upper(licence_number) = upper($2::text)) or (lower(name) = lower($1) and $2::text is null) limit 1`, [r.values.name, r.values.licence_number ?? null]);
      else if (entity === 'vendors') ex = await db.one(`select name from vendors where lower(name) = lower($1) or ($2::text is not null and gstin = $2) limit 1`, [r.values.name, r.values.gstin ?? null]);
      else ex = await db.one(`select name from ${res.table} where lower(name) = lower($1)`, [r.values.name]);
      if (ex) { r.status = 'duplicate'; r.existing = String(ex.name); r.messages.push(`Already exists: ${ex.name}${ex.gstin ? ` (${ex.gstin})` : ''}`); }
    }
    if (r.status === 'ok' && r.messages.length) r.status = 'error';
    out.push(r);
  }
  return out;
}

export function importRoutes(db: Db) {
  const app = new Hono();

  app.get('/entities', (c) => c.json(Object.fromEntries(Object.entries(IMPORT_ENTITIES).map(([k, v]) => [k, v.fields]))));

  app.post('/:entity/validate', async (c) => {
    const entity = c.req.param('entity') as Entity;
    if (!IMPORT_ENTITIES[entity]) throw bad('Unknown import type');
    const { rows } = await body(c, rowsSchema);
    const results = await validateRows(db, entity, rows);
    return c.json({ results, summary: summarize(results) });
  });

  app.post('/:entity/commit', async (c) => {
    const entity = c.req.param('entity') as Entity;
    if (!IMPORT_ENTITIES[entity]) throw bad('Unknown import type');
    const { rows } = await body(c, rowsSchema);
    const results = await validateRows(db, entity, rows);
    const toSave = results.filter((r) => r.status === 'ok');
    if (!toSave.length) return c.json({ saved: 0, results, summary: summarize(results) });
    await takeSnapshot(db, `Automatic copy before importing ${toSave.length} ${entity}`);
    const res = getResource(IMPORT_ENTITIES[entity].resource);
    await db.tx(async (t) => {
      for (const r of toSave) {
        const saved = await insertRow(t, res.table, r.values);
        r.values = { ...r.values, id: saved!.id };
      }
    });
    return c.json({ saved: toSave.length, results, summary: summarize(results) });
  });

  return app;
}

const summarize = (r: RowResult[]) => ({
  total: r.length,
  ok: r.filter((x) => x.status === 'ok').length,
  duplicate: r.filter((x) => x.status === 'duplicate').length,
  error: r.filter((x) => x.status === 'error').length,
  warnings: r.filter((x) => x.warnings.length).length,
});
