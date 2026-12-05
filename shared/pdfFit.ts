/**
 * Fill the A4 page: documents that end with totals / bank details / signatures (invoice, LR,
 * receipt, notes) should not stop halfway down the sheet with the signature floating in the
 * middle. pdfmake cannot "push to bottom", so:
 *   pass 1  lay the document out and read where its end marker lands on the last page
 *   pass 2  grow one filler row of the main table by exactly the free space left,
 *           so the table lines continue down and the closing block sits at the page bottom.
 * Multi-page documents get the same treatment on their last page; long tables still break
 * normally with repeated headers.
 */
import type { Content, TableCell, TDocumentDefinitions } from 'pdfmake/interfaces.js';

export const FILL_END_ID = 'sscr-fill-end';
export const FILL_ROW_ID = 'sscr-fill-row';
export const FILL_TABLE_END_ID = 'sscr-fill-table-end';
const FILL_KEY = '_sscrFillRow';
const PASS1_HEIGHT = 10; // filler row height while measuring (taller than its empty content)
const SAFETY = 6;        // points kept free above the bottom margin

/** The empty filler row for a table with `cols` columns (vertical lines continue through it). */
export function fillerRow(cols: number, marker = true): TableCell[] {
  // only ONE filler row per document may carry the marker id (pdfmake ids must be unique)
  return Array.from({ length: cols }, (_, i) => (i === 0 && marker ? { text: ' ', fontSize: 1, id: FILL_ROW_ID } : { text: '', fontSize: 1 }));
}

/** Marks `tableNode` as the table whose row `row` absorbs the free space. Returns the node. */
export function markFillTable<T extends object>(tableNode: T, row: number): T {
  (tableNode as Record<string, unknown>)[FILL_KEY] = row;
  return tableNode;
}

/** Invisible marker right after the main table (lets a long document complete the table's last page). */
export const fillTableEnd = (): Content => ({ text: ' ', fontSize: 1, lineHeight: 0.5, id: FILL_TABLE_END_ID });

/** Invisible marker placed after the closing block. */
export const fillEnd = (): Content => ({ text: ' ', fontSize: 1, id: FILL_END_ID });

/** Deep copy (functions / images kept) with the filler row height set. */
function withFillHeight<T>(node: T, height: number): T {
  if (Array.isArray(node)) return node.map((n) => withFillHeight(n, height)) as T;
  if (!node || typeof node !== 'object') return node;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(node as Record<string, unknown>)) out[k] = typeof v === 'function' ? v : withFillHeight(v, height);
  const row = (node as Record<string, unknown>)[FILL_KEY];
  if (typeof row === 'number' && out.table && typeof out.table === 'object') {
    (out.table as Record<string, unknown>).heights = (i: number) => (i === row ? height : 'auto');
    delete out[FILL_KEY];
  }
  return out as T;
}

function pageHeight(doc: TDocumentDefinitions) {
  const landscape = doc.pageOrientation === 'landscape';
  return landscape ? 595.28 : 841.89; // A4 in points
}
function bottomMargin(doc: TDocumentDefinitions) {
  const m = doc.pageMargins;
  if (typeof m === 'number') return m;
  if (Array.isArray(m)) return m.length === 4 ? m[3] : m.length === 2 ? m[1] : 40;
  return 40;
}

/** closing: the closing block was moved to the bottom of the last page; table: the table was extended to the
 *  bottom of its page and the closing block starts the next page; none: nothing to fill. */
export interface FitResult { doc: TDocumentDefinitions; filled: number; pages: number | null; mode: 'closing' | 'table' | 'none' }

/**
 * @param layout lays out a document completely (any renderer); used once to measure.
 */
export async function fitToPage(doc: TDocumentDefinitions, layout: (d: TDocumentDefinitions) => Promise<void> | void): Promise<FitResult> {
  let end: { page: number; top: number; pages: number } | null = null;
  let tableEnd: { page: number; top: number } | null = null;
  let rowPage: number | null = null;
  const probe = withFillHeight(doc, PASS1_HEIGHT);
  probe.pageBreakBefore = (node: any) => {
    if (node.id === FILL_END_ID) end = { page: node.pageNumbers[0], top: node.startPosition.top, pages: node.pages };
    if (node.id === FILL_ROW_ID) rowPage = node.pageNumbers[node.pageNumbers.length - 1];
    if (node.id === FILL_TABLE_END_ID) tableEnd = { page: node.pageNumbers[0], top: node.startPosition.top };
    return false;
  };
  await layout(probe);
  const e = end as { page: number; top: number; pages: number } | null;
  const t = tableEnd as { page: number; top: number } | null;
  const bottom = pageHeight(doc) - bottomMargin(doc) - SAFETY;
  const none: FitResult = { doc: withFillHeight(doc, PASS1_HEIGHT), filled: 0, pages: e?.pages ?? null, mode: 'none' };
  if (!e || rowPage === null) return none;
  // usual case: table and closing block end on the same page -> closing block to the page bottom
  if (rowPage === e.page) {
    const gap = bottom - e.top;
    return gap > 0 ? { doc: withFillHeight(doc, PASS1_HEIGHT + gap), filled: gap, pages: e.pages, mode: 'closing' } : none;
  }
  // the closing block did not fit under the table and starts a new page -> complete the table's page
  if (t && t.page === rowPage) {
    const gap = bottom - t.top;
    return gap > 0 ? { doc: withFillHeight(doc, PASS1_HEIGHT + gap), filled: gap, pages: e.pages, mode: 'table' } : none;
  }
  return none;
}

/** Deep copy of a document definition. pdfmake rewrites image nodes while laying out, so a document
 *  must not be laid out twice; lay out a copy instead. */
export function cloneDoc<T>(doc: T): T {
  if (Array.isArray(doc)) return doc.map((n) => cloneDoc(n)) as T;
  if (!doc || typeof doc !== 'object') return doc;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(doc as Record<string, unknown>)) out[k] = typeof v === 'function' ? v : cloneDoc(v);
  return out as T;
}
