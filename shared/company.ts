/**
 * Company details for documents.
 *
 * Each LR / invoice keeps a snapshot of the company details it was issued with, so a saved
 * document never changes when Settings change later. Anything the snapshot does not have
 * (fields added later, details filled in after the document was made, or an unreadable
 * snapshot) comes from the CURRENT settings. Nothing is hard-coded.
 */
type Row = Record<string, unknown>;

/** A snapshot may arrive as an object, a JSON string (older online data) or nothing. */
export function parseSnapshot(x: unknown): Row | null {
  let v = x;
  for (let i = 0; i < 2 && typeof v === 'string'; i++) {
    try { v = JSON.parse(v); } catch { return null; }
  }
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Row) : null;
}

const filled = (v: unknown) => v !== null && v !== undefined && !(typeof v === 'string' && v.trim() === '');

/** Current settings, overridden by every filled value of the document's snapshot. */
export function companyForDocument(current: Row | null | undefined, snapshot: unknown): Row {
  const snap = parseSnapshot(snapshot) ?? {};
  const out: Row = { ...(current ?? {}) };
  for (const [k, v] of Object.entries(snap)) {
    if (k === 'pdf_settings' && v && typeof v === 'object') out[k] = { ...((current?.[k] as Row) ?? {}), ...(v as Row) };
    else if (filled(v)) out[k] = v;
  }
  return out;
}
