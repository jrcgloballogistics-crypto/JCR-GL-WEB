/** Excel export / import via SheetJS (loaded on demand). */
import { dmy } from '@shared/format';

export interface XCol { key: string; label: string; type?: 'text' | 'money' | 'number' | 'date' | 'weight' }

const xlsx = () => import('xlsx');

/** Exports rows to .xlsx with real numbers (sum-able in Excel) and DD-MM-YYYY dates. */
export async function exportExcel(fileName: string, sheets: { name: string; columns: XCol[]; rows: Record<string, unknown>[]; totals?: Record<string, unknown> }[]) {
  const X = await xlsx();
  const wb = X.utils.book_new();
  for (const s of sheets) {
    const aoa: unknown[][] = [s.columns.map((c) => c.label)];
    for (const r of s.rows) {
      aoa.push(s.columns.map((c) => {
        const v = r[c.key];
        if (v === null || v === undefined) return '';
        if (c.type === 'money' || c.type === 'number' || c.type === 'weight') return Number(v);
        if (c.type === 'date') return dmy(String(v));
        return typeof v === 'object' ? JSON.stringify(v) : v;
      }));
    }
    if (s.totals) aoa.push(s.columns.map((c, i) => (i === 0 ? 'Total' : s.totals![c.key] !== undefined ? Number(s.totals![c.key]) : '')));
    const ws = X.utils.aoa_to_sheet(aoa);
    ws['!cols'] = s.columns.map((c) => ({ wch: Math.min(48, Math.max(10, c.label.length + 2, ...s.rows.slice(0, 200).map((r) => String(r[c.key] ?? '').length + 1))) }));
    s.columns.forEach((c, ci) => {
      if (c.type !== 'money') return;
      for (let ri = 1; ri < aoa.length; ri++) {
        const ref = X.utils.encode_cell({ r: ri, c: ci });
        if (ws[ref] && typeof ws[ref].v === 'number') ws[ref].z = '#,##,##0.00';
      }
    });
    X.utils.book_append_sheet(wb, ws, s.name.slice(0, 31).replace(/[\\/?*[\]:]/g, ' '));
  }
  X.writeFile(wb, fileName.endsWith('.xlsx') ? fileName : `${fileName}.xlsx`);
}

export interface SheetData { name: string; rows: unknown[][] }

/** Reads XLSX / XLSM / XLS / CSV in the browser. Macros are never executed. */
export async function readWorkbook(file: File): Promise<SheetData[]> {
  const X = await xlsx();
  const buf = await file.arrayBuffer();
  let wb;
  try {
    wb = X.read(buf, { type: 'array', cellDates: true, dense: false });
  } catch (e) {
    const msg = String((e as Error).message ?? e);
    if (/password|encrypt/i.test(msg)) throw new Error('This workbook is password-protected. Open it in Excel, remove the password (File → Info → Protect Workbook), save a copy and import that copy.');
    throw new Error('Could not read this file: ' + msg);
  }
  return wb.SheetNames.map((name) => ({
    name,
    rows: X.utils.sheet_to_json<unknown[]>(wb.Sheets[name], { header: 1, raw: false, defval: '', blankrows: false, dateNF: 'dd-mm-yyyy' }),
  }));
}
