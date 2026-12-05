import { Hono } from 'hono';
import type { Db } from '../db.js';
import { bad, HttpError, like, notFound, qp } from '../http.js';
import { cleanGstin, normalizeVehicleNo, stateByCode, stateByName } from '../../shared/india.js';

type Row = Record<string, unknown>;

export interface Resource {
  table: string;
  /** writable columns */
  columns: string[];
  numeric?: string[];
  /** numeric columns that are NOT NULL in the DB: a blank value is saved as 0 */
  zeroIfBlank?: string[];
  booleans?: string[];
  /** select list; must expose base table as "t" */
  select?: string;
  order: string;
  /** returns SQL condition using the given placeholder for the ILIKE pattern ($n) and raw value ($m) */
  search: (pat: string, raw: string) => string;
  /** row filter from query string, e.g. party_id for addresses */
  filters?: string[];
  normalize?: (r: Row) => Row;
  required?: string[];
  label: (r: Row) => string;
}

const nameSearch = (cols: string[]) => (pat: string) => '(' + cols.map((c) => `t.${c} ilike ${pat}`).join(' or ') + ')';

const fillState = (r: Row) => {
  if (typeof r.gstin === 'string') {
    const g = cleanGstin(r.gstin);
    r.gstin = g || null;
    if (g && g.length === 15) {
      r.state_code = r.state_code || g.slice(0, 2);
      r.state = r.state || stateByCode(g.slice(0, 2))?.name || null;
    }
  }
  if (r.state && !r.state_code) r.state_code = stateByName(String(r.state))?.code ?? null;
  return r;
};

export const RESOURCES: Record<string, Resource> = {
  parties: {
    table: 'parties',
    columns: ['name', 'party_type', 'gstin', 'pan', 'address', 'city', 'district', 'state', 'state_code', 'pin_code', 'contact_person',
      'mobile', 'alt_mobile', 'email', 'billing_address', 'notes', 'is_active', 'opening_balance', 'opening_balance_date'],
    numeric: ['opening_balance'],
    zeroIfBlank: ['opening_balance'],
    booleans: ['is_active'],
    order: 't.name',
    search: (pat, raw) => `(t.name ilike ${pat} or t.gstin ilike ${pat} or t.mobile ilike ${pat} or t.city ilike ${pat} or t.contact_person ilike ${pat} or t.party_code::text = ${raw})`,
    normalize: (r) => {
      fillState(r);
      if (typeof r.pan === 'string') r.pan = r.pan.toUpperCase();
      return r;
    },
    required: ['name'],
    label: (r) => String(r.name),
  },
  party_addresses: {
    table: 'party_addresses',
    columns: ['party_id', 'label', 'address', 'city', 'district', 'state', 'state_code', 'pin_code', 'gstin', 'contact_person', 'mobile', 'is_default'],
    booleans: ['is_default'],
    order: 't.is_default desc, t.label',
    search: nameSearch(['label', 'address', 'city']),
    filters: ['party_id'],
    normalize: fillState,
    required: ['party_id', 'address'],
    label: (r) => String(r.label),
  },
  vehicles: {
    table: 'vehicles',
    columns: ['vehicle_number', 'vehicle_type', 'capacity', 'capacity_unit', 'category', 'owner_name', 'owner_mobile', 'rc_number', 'rc_expiry',
      'insurance_company', 'insurance_policy_no', 'insurance_expiry', 'fitness_expiry', 'permit_number', 'permit_expiry', 'puc_number', 'puc_expiry', 'notes', 'is_active'],
    numeric: ['capacity'],
    booleans: ['is_active'],
    order: 't.vehicle_number',
    search: (pat, raw) => `(t.vehicle_number ilike '%' || upper(regexp_replace(${raw}, '[^A-Za-z0-9]', '', 'g')) || '%' or t.owner_name ilike ${pat} or t.vehicle_type ilike ${pat})`,
    normalize: (r) => {
      if (typeof r.vehicle_number === 'string') r.vehicle_number = normalizeVehicleNo(r.vehicle_number);
      for (const k of ['rc_number']) if (typeof r[k] === 'string') r[k] = (r[k] as string).toUpperCase();
      return r;
    },
    required: ['vehicle_number'],
    label: (r) => String(r.vehicle_number),
  },
  drivers: {
    table: 'drivers',
    columns: ['name', 'mobile', 'alt_mobile', 'licence_number', 'licence_expiry', 'address', 'assigned_vehicle_id', 'emergency_contact_name',
      'emergency_contact_number', 'notes', 'is_active'],
    booleans: ['is_active'],
    select: `t.*, (select json_build_object('vehicle_number', v.vehicle_number) from vehicles v where v.id = t.assigned_vehicle_id) as assigned_vehicle`,
    order: 't.name',
    search: nameSearch(['name', 'mobile', 'licence_number']),
    normalize: (r) => {
      if (typeof r.licence_number === 'string') r.licence_number = r.licence_number.toUpperCase();
      return r;
    },
    required: ['name'],
    label: (r) => String(r.name),
  },
  materials: {
    table: 'materials',
    columns: ['name', 'description', 'hsn_code', 'default_packing', 'default_unit', 'notes', 'is_active'],
    booleans: ['is_active'],
    order: 't.name',
    search: nameSearch(['name', 'hsn_code', 'description']),
    required: ['name'],
    label: (r) => String(r.name),
  },
  stations: {
    table: 'destinations',
    columns: ['name', 'address', 'district', 'state', 'state_code', 'pin_code', 'default_distance_km', 'default_transit_days', 'is_active'],
    numeric: ['default_distance_km', 'default_transit_days'],
    booleans: ['is_active'],
    order: 't.name',
    search: nameSearch(['name', 'district', 'state']),
    normalize: fillState,
    required: ['name'],
    label: (r) => String(r.name),
  },
  vendors: {
    table: 'vendors',
    columns: ['name', 'vendor_type', 'gstin', 'pan', 'state', 'mobile', 'contact_person', 'email', 'address', 'bank_details', 'notes', 'is_active',
      'opening_balance', 'opening_balance_date'],
    numeric: ['opening_balance'],
    zeroIfBlank: ['opening_balance'],
    booleans: ['is_active'],
    order: 't.name',
    search: nameSearch(['name', 'gstin', 'mobile', 'vendor_type']),
    normalize: (r) => {
      if (typeof r.gstin === 'string') r.gstin = cleanGstin(r.gstin) || null;
      return r;
    },
    required: ['name'],
    label: (r) => String(r.name),
  },
  expense_categories: {
    table: 'expense_categories',
    columns: ['name', 'applies_to', 'is_active'],
    booleans: ['is_active'],
    order: 't.name',
    search: nameSearch(['name']),
    required: ['name'],
    label: (r) => String(r.name),
  },
};

/** Records that keep history must not be deleted once used (FKs would silently unlink them). */
const IN_USE: Record<string, string> = {
  parties: `(select count(*) from lrs where consignor_id = $1 or consignee_id = $1 or billing_party_id = $1)
          + (select count(*) from invoices where party_id = $1) + (select count(*) from payments where party_id = $1)
          + (select count(*) from party_notes where party_id = $1)`,
  vehicles: `(select count(*) from lrs where vehicle_id = $1) + (select count(*) from trips where vehicle_id = $1) + (select count(*) from expenses where vehicle_id = $1)`,
  drivers: `(select count(*) from lrs where driver_id = $1) + (select count(*) from trips where driver_id = $1) + (select count(*) from expenses where driver_id = $1)`,
  vendors: `(select count(*) from expenses where vendor_id = $1) + (select count(*) from vendor_payments where vendor_id = $1) + (select count(*) from trips where vendor_id = $1)`,
  materials: `(select count(*) from lr_materials where material_id = $1)`,
  stations: `(select count(*) from lrs where from_station_id = $1 or to_station_id = $1)`,
  expense_categories: `(select count(*) from expenses where category_id = $1)`,
};

/** Keep whitelisted columns; '' -> null; numbers & booleans coerced. */
export function cleanRow(res: Resource, input: Row, partial: boolean): Row {
  const out: Row = {};
  for (const c of res.columns) {
    if (!(c in input)) continue;
    let v = input[c];
    if (typeof v === 'string') v = v.trim() === '' ? null : v.trim();
    if ((v === null || v === undefined) && res.zeroIfBlank?.includes(c)) v = 0;
    if (v !== null && res.numeric?.includes(c)) {
      const n = Number(v);
      if (!Number.isFinite(n)) throw bad(`${c.replace(/_/g, ' ')} must be a number`);
      v = n;
    }
    if (res.booleans?.includes(c)) v = v === true || v === 'true' || v === 1;
    out[c] = v;
  }
  const norm = res.normalize ? res.normalize(out) : out;
  for (const r of res.required ?? []) {
    if ((!partial || r in norm) && (norm[r] === null || norm[r] === undefined || norm[r] === '')) {
      throw bad(`${r.replace(/_/g, ' ')} is required`);
    }
  }
  return norm;
}

export function getResource(name: string): Resource {
  const r = RESOURCES[name];
  if (!r) throw new HttpError(404, 'Unknown master: ' + name);
  return r;
}

export async function insertRow(db: Db, table: string, row: Row) {
  const cols = Object.keys(row).filter((k) => row[k] !== undefined);
  if (!cols.length) throw bad('Nothing to save');
  return db.one(
    `insert into ${table} (${cols.join(', ')}) values (${cols.map((_, i) => `$${i + 1}`).join(', ')}) returning *`,
    cols.map((c) => toParam(row[c])),
  );
}

export async function updateRow(db: Db, table: string, id: string, row: Row) {
  const cols = Object.keys(row).filter((k) => row[k] !== undefined);
  if (!cols.length) return db.one(`select * from ${table} where id = $1`, [id]);
  return db.one(
    `update ${table} set ${cols.map((c, i) => `${c} = $${i + 2}`).join(', ')} where id = $1 returning *`,
    [id, ...cols.map((c) => toParam(row[c]))],
  );
}

/** JSON objects are passed as JSON text */
export const toParam = (v: unknown) => (v !== null && typeof v === 'object' && !(v instanceof Uint8Array) ? JSON.stringify(v) : v);

export function mastersRoutes(db: Db) {
  const app = new Hono();

  app.get('/:resource', async (c) => {
    const res = getResource(c.req.param('resource'));
    const params: unknown[] = [];
    const where: string[] = [];
    const q = qp(c, 'q');
    if (q) {
      params.push(like(q), q);
      const rawRef = `$${params.length}`;
      const cond = res.search(`$${params.length - 1}`, rawRef);
      // most searches only use the ILIKE pattern; Postgres rejects unused parameters
      if (!new RegExp(`\\${rawRef}(?!\\d)`).test(cond)) params.pop();
      where.push(cond);
    }
    const status = qp(c, 'status') ?? 'active';
    if (status === 'active') where.push('t.is_active');
    if (status === 'inactive') where.push('not t.is_active');
    for (const f of res.filters ?? []) {
      const v = qp(c, f);
      if (v) { params.push(v); where.push(`t.${f} = $${params.length}`); }
    }
    const extraType = qp(c, 'party_type'); // consignor | consignee: also matches "both"
    if (extraType && res.table === 'parties') {
      params.push(extraType);
      where.push(`(t.party_type = $${params.length}::party_type or t.party_type = 'both')`);
    }
    const pageSize = Math.min(Math.max(Number(qp(c, 'pageSize') ?? 25), 1), 1000);
    const page = Math.max(Number(qp(c, 'page') ?? 0), 0);
    const w = where.length ? 'where ' + where.join(' and ') : '';
    const rows = await db.query(
      `select ${res.select ?? 't.*'}, count(*) over()::int as _total from ${res.table} t ${w}
       order by ${res.order} limit ${pageSize} offset ${page * pageSize}`, params);
    const count = rows.length ? Number(rows[0]._total) : (page === 0 ? 0 : Number((await db.one(`select count(*)::int c from ${res.table} t ${w}`, params))?.c ?? 0));
    rows.forEach((r) => delete r._total);
    return c.json({ rows, count });
  });

  app.get('/:resource/:id', async (c) => {
    const res = getResource(c.req.param('resource'));
    const row = await db.one(`select ${res.select ?? 't.*'} from ${res.table} t where t.id = $1`, [c.req.param('id')]);
    if (!row) throw notFound();
    return c.json(row);
  });

  app.post('/:resource', async (c) => {
    const res = getResource(c.req.param('resource'));
    const row = cleanRow(res, await c.req.json(), false);
    const saved = await db.tx(async (t) => {
      if (res.table === 'party_addresses' && row.is_default) {
        await t.query(`update party_addresses set is_default = false where party_id = $1 and is_default`, [row.party_id]);
      }
      return insertRow(t, res.table, row);
    });
    const full = await db.one(`select ${res.select ?? 't.*'} from ${res.table} t where t.id = $1`, [saved!.id]);
    return c.json(full, 201);
  });

  app.put('/:resource/:id', async (c) => {
    const res = getResource(c.req.param('resource'));
    const id = c.req.param('id');
    const row = cleanRow(res, await c.req.json(), true);
    const saved = await db.tx(async (t) => {
      if (res.table === 'party_addresses' && row.is_default) {
        await t.query(`update party_addresses set is_default = false where party_id = (select party_id from party_addresses where id = $1) and is_default and id <> $1`, [id]);
      }
      return updateRow(t, res.table, id, row);
    });
    if (!saved) throw notFound();
    const full = await db.one(`select ${res.select ?? 't.*'} from ${res.table} t where t.id = $1`, [id]);
    return c.json(full);
  });

  app.delete('/:resource/:id', async (c) => {
    const res = getResource(c.req.param('resource'));
    const id = c.req.param('id');
    const check = IN_USE[c.req.param('resource')];
    if (check) {
      const used = await db.one<{ n: number }>(`select (${check})::int as n`, [id]);
      if (used && used.n > 0) {
        throw new HttpError(409, `This ${c.req.param('resource').replace(/s$/, '').replace('_', ' ')} is used in ${used.n} LR / invoice / payment / expense record(s), so it cannot be deleted. Mark it inactive instead. History is kept.`, 'in_use');
      }
    }
    const r = await db.one(`delete from ${res.table} where id = $1 returning id`, [id]);
    if (!r) throw notFound();
    return c.json({ ok: true });
  });

  return app;
}

/** Possible duplicates before saving a party (same GSTIN or same name). */
export async function partyDuplicates(db: Db, name: string, gstin: string | null, excludeId?: string) {
  return db.query(
    `select id, name, gstin, city from parties
     where (lower(regexp_replace(name, '\\s+', ' ', 'g')) = lower(regexp_replace(trim($1), '\\s+', ' ', 'g')) or ($2::text is not null and gstin = $2))
       and ($3::uuid is null or id <> $3) limit 5`,
    [name, gstin, excludeId ?? null],
  );
}
