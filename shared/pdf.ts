/**
 * pdfmake document definitions for every printable SSCR document (A4).
 * Pure functions: same output in the browser and in automated tests.
 * Fonts: Roboto (bundled with pdfmake), which includes the ₹ sign.
 *
 * Company details always come from the `co` object passed in (current settings merged with the
 * document's snapshot, see shared/company.ts). Nothing about the company is hard-coded here.
 * Documents that end with totals / signatures carry fill markers (shared/pdfFit.ts) so the
 * closing block sits at the bottom of the A4 sheet.
 */
import type { Content, ContentTable, TableCell, TDocumentDefinitions } from 'pdfmake/interfaces.js';
import { amountInWords } from './money.js';
import { companyAddress, dmy, dmyTime, money, qtyFmt, vehicleFmt, weight } from './format.js';
import { parseSnapshot } from './company.js';
import { hoursText, waitingHours } from './detention.js';
import { fillEnd, fillerRow, fillTableEnd, markFillTable } from './pdfFit.js';

const NAVY = '#142751';
const INK = '#1e293b';
const MUTED = '#5b6478';
const LINE = '#3b4a66';
const SOFT = '#eef3fb';
type Co = Record<string, any>;
type Any = Record<string, any>;
type M = [number, number, number, number];

// Page geometry (points). A4 = 595.28 × 841.89.
const PORTRAIT_MARGINS: M = [30, 28, 30, 34];
const LANDSCAPE_MARGINS: M = [26, 24, 26, 30];
/** LR copies: each copy must fit ONE A4 page, so slightly tighter page margins (footer still fits in the bottom one). */
const LR_LANDSCAPE_MARGINS: M = [20, 16, 20, 22];
const LR_PORTRAIT_MARGINS: M = [22, 18, 22, 24];

const pad = (h: number, v: number) => ({ paddingLeft: () => h, paddingRight: () => h, paddingTop: () => v, paddingBottom: () => v });
const layoutBox = { hLineWidth: () => 0.7, vLineWidth: () => 0.7, hLineColor: () => LINE, vLineColor: () => LINE, ...pad(5, 3.5) };
const layoutNone = { hLineWidth: () => 0, vLineWidth: () => 0, ...pad(0, 0) };
const layoutRows = { ...layoutNone, paddingLeft: (i: number) => (i === 0 ? 0 : 6), paddingRight: () => 0, paddingTop: () => 1.2, paddingBottom: () => 1.2 };
/** Item tables: outer frame + vertical lines; horizontal lines only under the header, between items and above the totals. */
const itemLayout = (bodyRows: number, opts: { fillRow?: number } = {}) => ({
  ...layoutBox,
  hLineWidth: (i: number) => (i === 0 || i === 1 || i === bodyRows ? 0.7 : opts.fillRow !== undefined && i === opts.fillRow + 1 ? 0.7 : i === opts.fillRow ? 0 : 0.3),
  hLineColor: (i: number) => (i <= 1 || i === bodyRows || (opts.fillRow !== undefined && i === opts.fillRow + 1) ? LINE : '#c7cedb'),
  ...pad(5, 4),
});

const lbl = (t: string): Content => ({ text: t.toUpperCase(), fontSize: 6.8, color: MUTED, bold: true, characterSpacing: 0.3 });
const val = (t: unknown, extra: Any = {}): Content => ({ text: t === null || t === undefined || t === '' ? '—' : String(t), fontSize: 9.5, color: INK, ...extra });
const cell = (label: string, value: unknown, extra: Any = {}): TableCell => ({ stack: [lbl(label), val(value, { margin: [0, 1.5, 0, 0], ...extra })] });
const blank = (s?: unknown) => (s !== null && s !== undefined && String(s).trim() ? String(s) : '');
const has = (s?: unknown) => blank(s) !== '';
const sectionTitle = (t: string): Content => ({ text: t.toUpperCase(), bold: true, fontSize: 7.8, color: NAVY, characterSpacing: 0.4, margin: [0, 0, 0, 2] });
const th = (t: string, align: 'left' | 'right' | 'center' = 'left'): TableCell => ({ text: t, bold: true, fontSize: 8, fillColor: SOFT, alignment: align, color: NAVY });
const kv = (k: string, v: unknown, extra: Any = {}): TableCell[] => [{ text: k, fontSize: 8.5, color: MUTED }, { text: blank(v) || '—', fontSize: 9, ...extra }];

// ----------------------------------------------------------------------
// Shared header: logo · company identity · document title
// ----------------------------------------------------------------------
const nameSize = (co: Co, max: number) => { const n = blank(co.company_name).length; return Math.min(max, n > 36 ? 15 : n > 28 ? 16.5 : max); };

function companyLines(co: Co, opts: { blessing?: boolean; nameSize?: number } = {}): Content[] {
  const contact = [has(co.phones) ? `Phone: ${co.phones}` : '', has(co.email) ? `Email: ${co.email}` : '', has(co.website) ? `Web: ${co.website}` : ''].filter(Boolean).join('   ·   ');
  const state = has(co.state) ? `State: ${co.state}${has(co.state_code) ? ` (Code ${co.state_code})` : ''}` : '';
  return [
    ...(opts.blessing && has(co.header_blessing) ? [{ text: co.header_blessing, fontSize: 7.5, color: MUTED, alignment: 'center' as const, margin: [0, 0, 0, 3] as M }] : []),
    { text: blank(co.company_name).toUpperCase() || 'COMPANY NAME (set it in Settings)', fontSize: nameSize(co, opts.nameSize ?? 18), bold: true, color: NAVY, alignment: 'center', characterSpacing: 0.4 },
    ...(has(companyAddress(co)) ? [{ text: companyAddress(co), fontSize: 8.8, alignment: 'center' as const, margin: [0, 3, 0, 0] as M, color: INK }] : []),
    ...(state || contact ? [{ text: [state, contact].filter(Boolean).join('   ·   '), fontSize: 8.3, alignment: 'center' as const, margin: [0, 1.5, 0, 0] as M, color: INK }] : []),
    {
      text: [
        { text: 'GSTIN: ', bold: true, color: NAVY }, { text: blank(co.gstin) || '—', bold: true },
        ...(has(co.pan) ? [{ text: '      PAN: ', bold: true, color: NAVY }, { text: String(co.pan), bold: true }] : []),
      ],
      fontSize: 9.5, alignment: 'center', margin: [0, 3, 0, 0],
    },
  ];
}

/** Company header. With a `title` it gets a side box (landscape LR); without, use titleBand() below it. */
function header(co: Co, logo: string | null | undefined, title: Content | null, opts: { blessing?: boolean; nameSize?: number; titleWidth?: number } = {}): Content {
  const showLogo = !!logo && co?.pdf_settings?.show_logo !== false;
  const body: TableCell[] = [
    ...(showLogo ? [{ image: logo!, fit: [66, 66], alignment: 'center' as const, margin: [0, 3, 0, 3] as M }] : []),
    // balance the logo on the right so the company block stays centred on the page
    { stack: companyLines(co, opts), margin: [4, 4, showLogo && !title ? 46 : 4, 5] },
    ...(title ? [{ ...(title as object), fillColor: SOFT } as TableCell] : []),
  ];
  return {
    table: { widths: [...(showLogo ? [74] : []), '*', ...(title ? [opts.titleWidth ?? 165] : [])], body: [body] },
    layout: { ...layoutBox, vLineWidth: (i: number) => (i === 0 || i === body.length ? 0.7 : showLogo && i === 1 ? 0 : 0.7) },
  };
}

/** Full-width document title band: TITLE in the middle, small labels left / right. */
function titleBand(title: string, left: Content = { text: '' }, right: Content = { text: '' }): Content {
  return {
    table: { widths: ['*', 'auto', '*'], body: [[
      { ...(left as object), fontSize: 8.5, margin: [0, 2.5, 0, 0] } as TableCell,
      { text: title, bold: true, fontSize: 14, color: NAVY, alignment: 'center', characterSpacing: 1.5 },
      { ...(right as object), fontSize: 8.5, alignment: 'right', margin: [0, 2.5, 0, 0] } as TableCell,
    ]] },
    layout: { ...layoutBox, vLineWidth: (i: number) => (i === 0 || i === 3 ? 0.7 : 0), fillColor: () => SOFT, ...pad(6, 4) },
  };
}

function titleBlock(title: string, lines: Content[] = [], size = 15): Content {
  return {
    stack: [
      { text: title, bold: true, fontSize: size, color: NAVY, alignment: 'center', margin: [0, 6, 0, 3] },
      ...lines,
    ],
  };
}
const stamp = (t: string, color: string): Content => ({ text: t, bold: true, fontSize: 12, color, alignment: 'center', margin: [0, 3, 0, 0], characterSpacing: 1 });

function footer(docLabel: string, sideMargin: number) {
  return (page: number, pages: number): Content => ({
    columns: [
      { text: docLabel, fontSize: 7, color: '#7a8296' },
      { text: `Page ${page} of ${pages}`, fontSize: 7, color: '#7a8296', alignment: 'right', width: 70 },
    ],
    margin: [sideMargin, 10, sideMargin, 0],
  });
}

const join = (...xs: Content[]): Content[] => xs.map((x, i) => (i === 0 ? x : { ...(x as object), margin: [0, -0.7, 0, 0] } as Content));

function signatureBox(co: Co, signature: string | null | undefined, opts: { height?: number } = {}): Content {
  return {
    stack: [
      { text: `For ${blank(co.company_name).toUpperCase()}`, bold: true, alignment: 'center', fontSize: 9, color: NAVY },
      signature ? { image: signature, fit: [150, opts.height ?? 42], alignment: 'center', margin: [0, 3, 0, 0] } : { text: ' ', margin: [0, opts.height ?? 30, 0, 0] },
      ...(has(co.authorised_signatory) ? [{ text: co.authorised_signatory, alignment: 'center' as const, fontSize: 8.5, margin: [0, 2, 0, 0] as M }] : []),
      { canvas: [{ type: 'line', x1: 30, y1: 2, x2: 200, y2: 2, lineWidth: 0.5, lineColor: '#94a3b8' }], margin: [0, 2, 0, 0] },
      { text: 'Authorised Signatory', alignment: 'center', fontSize: 8, color: MUTED, margin: [0, 2, 0, 0] },
    ],
  };
}

function bankLines(co: Co): TableCell[][] {
  const rows: [string, unknown, boolean][] = [
    ['Account name', co.bank_account_holder, false],
    ['Bank', co.bank_name, false],
    ['Branch', co.bank_branch, false],
    ['Account no.', co.bank_account_no, true],
    ['IFSC', co.bank_ifsc, true],
    ['UPI ID', co.bank_upi_id, true],
  ];
  return rows.filter(([, v]) => has(v)).map(([k, v, b]) => kv(k, v, { bold: b }));
}

// ======================================================================
// LR / BILTY (Goods Consignment Note) — A4 landscape by default
// ======================================================================
export function lrDoc(lr: Any, opts: { logo?: string | null; signature?: string | null; copies?: string[] } = {}): TDocumentDefinitions {
  const co: Co = parseSnapshot(lr.company_snapshot) ?? {};
  const copies = opts.copies?.length ? opts.copies : (co.pdf_settings?.lr_copies?.length ? co.pdf_settings.lr_copies : ['Consignor Copy']);
  const orientation = co.pdf_settings?.lr_orientation === 'portrait' ? 'portrait' : 'landscape';
  const content: Content[] = [];
  let fillTable: ContentTable | null = null;
  copies.forEach((copy: string, idx: number) => {
    const { blocks, table } = lrCopy(lr, co, copy, opts, orientation, idx === copies.length - 1);
    if (idx > 0) (blocks[0] as Any).pageBreak = 'before';
    content.push(...blocks);
    // fill the last copy's page (each copy starts on its own page)
    if (idx === copies.length - 1) fillTable = table;
  });
  if (fillTable) content.push(fillEnd());
  return {
    pageSize: 'A4',
    pageOrientation: orientation,
    pageMargins: orientation === 'landscape' ? LR_LANDSCAPE_MARGINS : LR_PORTRAIT_MARGINS,
    info: { title: `LR ${lr.lr_number}`, author: blank(co.company_name), subject: 'Consignment Note' },
    defaultStyle: { font: 'Roboto', fontSize: 8.6, lineHeight: 1.08, color: INK },
    footer: footer(`GR No. ${lr.lr_number} · ${blank(co.company_name)} · Computer generated consignment note`, orientation === 'landscape' ? LR_LANDSCAPE_MARGINS[0] : LR_PORTRAIT_MARGINS[0]),
    content,
  };
}

function lrCopy(lr: Any, co: Co, copy: string, opts: { logo?: string | null; signature?: string | null }, orientation: string, marker: boolean): { blocks: Content[]; table: ContentTable } {
  const landscape = orientation === 'landscape';
  // compact versions of the shared helpers (LR only): every field stays, with tighter spacing
  const lbox = { ...layoutBox, ...pad(4, 2.2) };
  const lrows = { ...layoutRows, paddingTop: () => 0.6, paddingBottom: () => 0.6 };
  const lcell = (label: string, value: unknown, extra: Any = {}): TableCell => ({ stack: [{ ...(lbl(label) as object), fontSize: 6.4 } as Content, val(value, { fontSize: 8.8, margin: [0, 0.8, 0, 0], ...extra })] });
  const lsec = (t: string): Content => ({ ...(sectionTitle(t) as object), fontSize: 7.2, margin: [0, 0, 0, 1] } as Content);
  const title = titleBlock(blank(co.lr_title) || 'CONSIGNMENT NOTE', [
    { table: { widths: ['*'], body: [[{ text: copy.toUpperCase(), bold: true, fontSize: 9, color: '#fff', fillColor: NAVY, alignment: 'center' }]] }, layout: { ...layoutNone, ...pad(0, 2) }, margin: [6, 0, 6, 2] },
    { text: 'Lorry Receipt / Goods Consignment Note', fontSize: 7.4, alignment: 'center', color: MUTED },
    ...(has(co.lr_caution_text) ? [{ text: co.lr_caution_text, fontSize: 6.8, alignment: 'center' as const, italics: true, margin: [4, 1, 4, 0] as M, color: MUTED }] : []),
    ...(lr.status === 'cancelled' ? [stamp('CANCELLED', '#c0392b')] : []),
    ...(lr.status === 'draft' ? [stamp('DRAFT', '#b7791f')] : []),
  ], blank(co.lr_title).length > 22 ? 11 : 13);

  const driver = [lr.driver_name, lr.driver_mobile].filter(has).join(' · ');
  const grid1: TableCell[] = [
    lcell('GR / LR No.', lr.lr_number, { bold: true, fontSize: 12, color: NAVY }), lcell('LR Date', dmy(lr.lr_date), { bold: true }),
    lcell('Vehicle No.', vehicleFmt(lr.vehicle_number), { bold: true }), lcell('Driver', driver),
    lcell('From (loading)', lr.loading_station, { bold: true }), lcell('To (unloading)', lr.delivery_station, { bold: true }),
    lcell('E-Way Bill', [blank(lr.eway_bill_no), lr.eway_bill_valid_upto ? `valid till ${dmy(lr.eway_bill_valid_upto)}` : ''].filter(Boolean).join(' · ')),
    lcell('Invoice No. / Date', [blank(lr.invoice_no), lr.invoice_date ? dmy(lr.invoice_date) : ''].filter(Boolean).join(' · ')),
  ];
  const grid2: TableCell[] = [
    lcell('Pick up', lr.pickup_type), lcell('Delivery', lr.delivery_type), lcell('Load type', lr.load_type),
    lcell('Payment status', lr.payment_status, { bold: true }), lcell('Distance', lr.distance_km ? `${qtyFmt(lr.distance_km)} km` : ''),
    lcell('Transit days', lr.transit_days), lcell('C.N. No.', lr.cn_number), lcell('Reference No.', lr.reference_no),
  ];
  const cols = landscape ? 8 : 4;
  const rowsOf = (cells: TableCell[]) => (landscape ? [cells] : [cells.slice(0, 4), cells.slice(4)]);

  const party = (t: string, p: { name?: string; address?: string; gstin?: string; state?: string; code?: string; contact?: string }): TableCell => ({
    stack: [
      lsec(t),
      { text: p.name || '—', bold: true, fontSize: 9.6, margin: [0, 0, 0, 1] },
      ...(has(p.address) ? [{ text: p.address, fontSize: 8 }] : []),
      { text: [p.gstin ? { text: 'GSTIN: ', bold: true } : '', p.gstin ?? '', p.state ? `   State: ${p.state}${p.code ? ` (${p.code})` : ''}` : ''], fontSize: 8, margin: [0, 1, 0, 0] },
      ...(p.contact ? [{ text: `Contact: ${p.contact}`, fontSize: 8 }] : []),
    ],
  });
  const parties: Content = {
    table: { widths: ['*', '*', '*'], body: [[
      party('Consignor (sender)', { name: lr.consignor_name, address: lr.consignor_address, gstin: lr.consignor_gstin, state: lr.consignor_state, code: lr.consignor_state_code, contact: lr.consignor_contact }),
      party('Consignee (receiver)', { name: lr.consignee_name, address: lr.consignee_address, gstin: lr.consignee_gstin, state: lr.consignee_state, code: lr.consignee_state_code, contact: lr.consignee_contact }),
      party('Billing party', { name: lr.billing_party_name, address: lr.billing_party_address, gstin: lr.billing_party_gstin }),
    ]] },
    layout: lbox,
  };

  const materials: Any[] = lr.materials ?? [];
  const totalPkgs = materials.reduce((s, m) => s + Number(m.packages ?? 0), 0);
  const totalValue = materials.reduce((s, m) => s + Number(m.goods_value ?? 0), 0);
  const itemRows: TableCell[][] = materials.map((m, i) => [
    { text: String(i + 1), alignment: 'center' }, { text: blank(m.description) || '—' }, { text: blank(m.hsn_code) },
    { text: qtyFmt(m.packages), alignment: 'right' }, { text: blank(m.packing_method) }, { text: blank(m.invoice_no) },
    { text: [qtyFmt(m.quantity), m.unit].filter(has).join(' '), alignment: 'right' }, { text: money(m.goods_value), alignment: 'right' },
  ]);
  if (!materials.length) itemRows.push([{ text: 'No material rows', colSpan: 8, italics: true, color: '#888' }, '', '', '', '', '', '', '']);
  const body: TableCell[][] = [
    [th('Sr.', 'center'), th('Description of goods (said to contain)'), th('HSN'), th('Packages', 'right'), th('Method of packing'), th('Invoice no.'), th('Quantity', 'right'), th('Value (₹)', 'right')],
    ...itemRows,
    fillerRow(8, marker),
    [{ text: 'Total', bold: true, colSpan: 3, alignment: 'right' }, '', '', { text: qtyFmt(totalPkgs), bold: true, alignment: 'right' }, '', '', '',
      { text: money(totalValue), bold: true, alignment: 'right' }],
  ];
  const fillIdx = body.length - 2;
  const matTable = markFillTable({
    table: { headerRows: 1, dontBreakRows: true, widths: landscape ? [24, '*', 52, 56, 92, 96, 70, 84] : [18, '*', 40, 42, 58, 60, 50, 64], body },
    layout: { ...itemLayout(body.length, { fillRow: fillIdx }), ...pad(4, 2.6) },
  } as ContentTable, fillIdx);

  const w = (label: string, v: unknown, u: unknown, bold = false): TableCell[] => [{ text: label, fontSize: 8, color: MUTED }, { text: weight(v as number, u as string) || '—', alignment: 'right', fontSize: 8.4, bold }];
  const weights: Content = {
    stack: [lsec('Weight details'), {
      table: { widths: ['*', 'auto'], body: [
        ...([
          ['Actual weight (loading)', lr.actual_loading_weight, lr.actual_loading_weight_unit], ['Net weight', lr.net_weight, lr.net_weight_unit],
          ['Gross weight', lr.gross_weight, lr.gross_weight_unit], ['Charged weight', lr.charged_weight, lr.charged_weight_unit],
          ['Min. guarantee weight', lr.min_guarantee_weight, lr.min_guarantee_weight_unit], ['Actual weight (unloading)', lr.actual_unloading_weight, lr.actual_unloading_weight_unit],
        ] as [string, unknown, unknown][]).filter(([k, v]) => k === 'Charged weight' || has(v)).map(([k, v, u]) => w(k, v, u, k === 'Charged weight')),
      ] },
      layout: lrows,
    }],
  };
  const docs: Any[] = lr.documents ?? [];
  const reported = lr.unloading_reported_at, unloaded = lr.unloaded_at;
  const wait = waitingHours(reported, unloaded);
  const documents: Content = {
    stack: [
      lsec('Documents & unloading'),
      { text: [{ text: 'E-Way Bill: ', bold: true }, blank(lr.eway_bill_no) || '—', lr.eway_bill_date ? `  dt. ${dmy(lr.eway_bill_date)}` : ''], fontSize: 8 },
      { text: [{ text: 'Invoice: ', bold: true }, blank(lr.invoice_no) || '—', lr.invoice_date ? `  dt. ${dmy(lr.invoice_date)}` : ''], fontSize: 8, margin: [0, 1, 0, 0] },
      ...docs.map((d) => ({ text: [{ text: `${d.doc_type}: `, bold: true }, blank(d.doc_number) || '—', d.doc_date ? `  dt. ${dmy(d.doc_date)}` : '', d.details ? `  ${d.details}` : ''], fontSize: 8, margin: [0, 1, 0, 0] as M })),
      ...(reported || unloaded ? [
        { text: [{ text: 'Reported at destination: ', bold: true }, reported ? dmyTime(reported) : '—'], fontSize: 8, margin: [0, 2.5, 0, 0] as M },
        { text: [{ text: 'Unloading completed: ', bold: true }, unloaded ? dmyTime(unloaded) : '—'], fontSize: 8, margin: [0, 1, 0, 0] as M },
        ...(wait !== null ? [{ text: [{ text: 'Waiting time: ', bold: true }, hoursText(wait)], fontSize: 8, margin: [0, 1, 0, 0] as M }] : []),
      ] : []),
    ],
  };
  // No FREIGHT DETAILS box on LR copies (charges stay in the data and on the invoice).
  const paidBy: TableCell[] = [
    lcell('Freight paid by', lr.freight_paid_by), lcell('GST paid by', lr.gst_paid_by),
    lcell('GST / GTA', [lr.gst_applicability, lr.exempt_status].filter(has).join(' · ')),
    lcell('Transit insurance', [lr.transit_insurance_by, lr.insurance_company, lr.insurance_policy_no].filter(has).join(' · ')),
    lcell('Booked by', lr.booked_by), lcell('Octroi paid by', lr.octroi_paid_by),
  ];
  const loadingDetention = [lr.loading_detention, lr.reporting_at ? `reported ${dmyTime(lr.reporting_at)}` : '', lr.releasing_at ? `released ${dmyTime(lr.releasing_at)}` : '', lr.detention_reason].filter(has).join(' · ');

  const sig = (role: string) => (lr.signatures ?? []).find((s: Any) => s.role === role) ?? {};
  const signBox = (t: string, role: string, image?: string | null): TableCell => ({
    stack: [
      { text: t, bold: true, fontSize: 7.6, color: NAVY },
      image ? { image, fit: [130, 28], margin: [0, 1, 0, 0] } : { text: ' ', margin: [0, 14, 0, 0] },
      { text: [sig(role).signer_name, sig(role).designation_contact].filter(has).join(' · ') || ' ', fontSize: 7.6, margin: [0, 1, 0, 0] },
      { canvas: [{ type: 'line', x1: 0, y1: 2, x2: landscape ? 175 : 110, y2: 2, lineWidth: 0.5, lineColor: '#94a3b8' }] },
      { text: role === 'consignee' ? 'Name / signature / rubber stamp' : 'Name & signature', fontSize: 6.6, color: MUTED },
    ],
  });

  const blocks: Content[] = [
    ...join(
      header(co, opts.logo, title, { nameSize: landscape ? 17 : 15, titleWidth: landscape ? 200 : 150 }),
      { table: { widths: Array(cols).fill('*'), body: [...rowsOf(grid1), ...rowsOf(grid2)] }, layout: lbox },
      parties,
      matTable,
    ),
    ...(marker ? [fillTableEnd()] : []),
    {
      unbreakable: true,
      stack: join(
        { table: { widths: landscape ? [260, '*'] : [190, '*'], body: [[weights, documents]] }, layout: lbox },
        { table: { widths: Array(landscape ? 6 : 3).fill('*'), body: landscape ? [paidBy] : [paidBy.slice(0, 3), paidBy.slice(3)] }, layout: lbox },
        { table: { widths: ['*'], body: [[{ text: [{ text: 'Remarks / special instructions: ', bold: true }, blank(lr.remarks) || '—',
          loadingDetention ? { text: `\nLoading detention: ${loadingDetention}` } : ''], fontSize: 8 }]] }, layout: lbox },
        ...(has(co.lr_declaration) ? [{ table: { widths: ['*'], body: [[{ text: co.lr_declaration, fontSize: 7.4, italics: true }]] }, layout: lbox } as Content] : []),
        {
          table: { widths: ['*', '*', '*', '*'], body: [[
            signBox('CONSIGNOR / REPRESENTATIVE', 'consignor'), signBox('CONSIGNEE', 'consignee'),
            signBox('DRIVER', 'driver'), signBox(`FOR ${blank(co.company_name).toUpperCase()}`, 'transporter', opts.signature),
          ]] },
          layout: lbox,
        },
      ).concat(has(co.lr_terms) ? [{ stack: [{ text: 'Terms & conditions', bold: true, fontSize: 7 }, { text: co.lr_terms, fontSize: 6.6, color: '#4a5266' }], margin: [0, 2, 0, 0] as M }] : []),
    },
  ];
  return { blocks, table: matTable };
}

// ======================================================================
// TAX INVOICE (A4 portrait)
// ======================================================================
export function invoiceDoc(inv: Any, opts: { logo?: string | null; signature?: string | null; copyLabel?: string } = {}): TDocumentDefinitions {
  const co: Co = parseSnapshot(inv.company_snapshot) ?? {};
  const lines: Any[] = inv.lines ?? [];
  const rcm = inv.tax_type === 'rcm';

  const band = titleBand(blank(co.invoice_title) || 'TAX INVOICE',
    { text: [{ text: 'Invoice No. ', color: MUTED }, { text: String(inv.invoice_number ?? ''), bold: true, color: NAVY }] },
    inv.status === 'cancelled' ? { text: 'CANCELLED', bold: true, color: '#c0392b' } : { text: opts.copyLabel ?? 'Original for recipient', color: MUTED });

  const info: Content = {
    table: { widths: ['*', '*', '*', '*', '*', '*'], body: [[
      cell('Invoice Date', dmy(inv.invoice_date), { bold: true }), cell('Due Date', dmy(inv.due_date), { bold: true }),
      cell('Place of Supply', [inv.place_of_supply, inv.party_state_code ? `(${inv.party_state_code})` : ''].filter(has).join(' ')),
      cell('Reverse Charge', rcm ? 'Yes' : 'No'), cell('Vendor Code', inv.vendor_code), cell('SAC', co.default_sac_code ?? lines[0]?.hsn_sac),
    ]] },
    layout: layoutBox,
  };

  const billTo: TableCell = {
    stack: [
      sectionTitle('Bill to'),
      { text: inv.party_name ?? '—', bold: true, fontSize: 11.5, margin: [0, 0, 0, 2] },
      ...(has(inv.party_address) ? [{ text: inv.party_address, fontSize: 9 }] : []),
      { text: [{ text: 'GSTIN: ', bold: true }, blank(inv.party_gstin) || 'Unregistered'], fontSize: 9, margin: [0, 3, 0, 0] },
      ...(has(inv.party_state) ? [{ text: [{ text: 'State: ', bold: true }, `${inv.party_state}${inv.party_state_code ? ` (Code ${inv.party_state_code})` : ''}`], fontSize: 9 }] : []),
    ],
  };

  // ---- lines: one row per LR, every detail in its own column ----
  // A detention claim belonging to an LR on this invoice is shown in that LR's Detention column (and in its
  // row total) instead of as a separate row; the amount is still counted once. Unlinked claims keep their own row.
  const lrIdsHere = new Set(lines.filter((l) => l.line_type !== 'detention' && l.lr_id).map((l) => l.lr_id));
  const claimsFor = (lrId: unknown) => lines.filter((d) => d.line_type === 'detention' && d.detention_lr_id && d.detention_lr_id === lrId);
  const rowsToShow = lines.filter((l) => !(l.line_type === 'detention' && l.detention_lr_id && lrIdsHere.has(l.detention_lr_id)));
  const dash = '—';
  const keep = (v: unknown) => blank(v).replace(/ /g, '\u00a0'); // no-break spaces: value never splits across lines
  const amt = (v: unknown) => (Number(v) ? money(v as number) : dash);
  const C = 6.7; // table text size (fits 15 columns across A4 portrait)
  const tc = (text: unknown, align: 'left' | 'right' | 'center' = 'left', extra: Any = {}): TableCell => ({ text: blank(text) || dash, alignment: align, fontSize: C, ...extra });
  const hc = (t: string, align: 'left' | 'right' | 'center' = 'left'): TableCell => ({ text: t, bold: true, fontSize: 6.3, fillColor: SOFT, alignment: align, color: NAVY });
  const detLabel = (lbl2: string, v: string) => [{ text: lbl2 + ': ', color: MUTED }, { text: v, bold: true }];
  // date and time stay together; everything else may wrap inside the full-width detail row
  const dt = (iso: string) => dmyTime(iso).replace(' ', '\u00a0');
  const claimText = (d: Any) => [
    `waiting ${hoursText(Number(d.detention_total_hours))}, free ${hoursText(Number(d.detention_free_hours))}, chargeable ${qtyFmt(d.detention_chargeable_hours)} h`,
    `${qtyFmt(d.detention_units)} ${d.detention_basis === 'hour' ? 'hour(s)' : 'day(s)'} × ₹${money(d.detention_rate)} = ₹${money(d.detention_calculated_amount)}`,
    ...(Number(d.detention_charges) !== Number(d.detention_calculated_amount) ? [`claimed ₹${money(d.detention_charges)}`] : []),
  ].join(' · ');

  const COLS = 15;
  const body: TableCell[][] = [[
    hc('Sr.\nNo.', 'center'), hc('Date'), hc('LR No.'), hc('Vehicle No.'), hc('Material'), hc('Route'), hc('SAC', 'center'), hc('Weight', 'right'),
    hc('Rate\n(₹)', 'right'), hc('Freight\n(₹)', 'right'), hc('Loading\n(₹)', 'right'), hc('Unloading\n(₹)', 'right'), hc('Other\nCharges (₹)', 'right'),
    hc('Detention\n(₹)', 'right'), hc('Total\nAmount (₹)', 'right'),
  ]];
  const detailRows = new Set<number>();
  const sums = { freight: 0, loading: 0, unloading: 0, other: 0, detention: 0, total: 0 };
  rowsToShow.forEach((l, i) => {
    const isClaim = l.line_type === 'detention';
    const claims = isClaim ? [l] : claimsFor(l.lr_id);
    const detention = claims.reduce((t, d) => t + Number(d.detention_charges ?? 0), 0);
    const total = isClaim ? Number(l.amount) : Number(l.amount) + detention;
    sums.freight += Number(l.freight_amount ?? 0); sums.loading += Number(l.loading_charges ?? 0); sums.unloading += Number(l.unloading_charges ?? 0);
    sums.other += Number(l.other_charges ?? 0); sums.detention += detention; sums.total += total;
    const route = [l.from_station, l.to_station].filter(has).join(' to ');
    body.push([
      tc(String(i + 1), 'center'),
      tc(isClaim ? '' : dmy(l.lr_date)),
      tc(isClaim ? l.detention_lr_number : l.lr_number, 'left', { bold: true }),
      tc(keep(vehicleFmt(l.vehicle_number))),
      tc(isClaim ? '' : l.material),
      tc(isClaim ? '' : route),
      tc(l.hsn_sac, 'center'),
      tc(isClaim ? '' : keep(weight(l.charged_weight, l.weight_unit)), 'right'),
      tc(isClaim ? (Number(l.detention_rate) ? `${money(l.detention_rate)}/${l.detention_basis === 'hour' ? 'h' : 'day'}` : '') : (Number(l.rate) ? money(l.rate) : ''), 'right'),
      tc(amt(l.freight_amount), 'right'), tc(amt(l.loading_charges), 'right'), tc(amt(l.unloading_charges), 'right'), tc(amt(l.other_charges), 'right'),
      tc(amt(detention), 'right'),
      tc(money(total), 'right', { bold: true }),
    ]);
    // secondary detail row for the same LR: reporting / unloading times, detention calculation, other particulars
    type Frag = { text: string; color?: string; bold?: boolean };
    const lines2: Frag[][] = [];           // each entry = one printed line in the detail row
    const parts: Frag[][] = [];
    if (l.reporting_at || l.unloading_at) {
      const wait = waitingHours(l.reporting_at, l.unloading_at);
      lines2.push([...detLabel('Reporting', l.reporting_at ? dt(l.reporting_at) : dash), { text: '        ' },
        ...detLabel('Unloading Completed', l.unloading_at ? dt(l.unloading_at) : dash)]);
      if (wait !== null) lines2.push(detLabel('Waiting', hoursText(wait)));
    }
    for (const d of claims) {
      parts.push(detLabel('Detention', claimText(d)));
      if (has(d.detention_adjustment_reason)) parts.push(detLabel('Detention reason', String(d.detention_adjustment_reason)));
    }
    const generic = !has(l.description) || l.description === 'Freight / transportation charges';
    if (!isClaim && !generic) parts.push(detLabel('Particulars', String(l.description)));
    if (isClaim && has(l.description)) parts.push(detLabel('Particulars', String(l.description)));
    lines2.push(...parts);
    if (lines2.length) {
      detailRows.add(body.length);
      body.push([{ colSpan: COLS, stack: lines2.map((ln) => ({ text: ln, fontSize: 7.4, lineHeight: 1.15 })), margin: [2, 0, 0, 1] } as TableCell,
        ...Array(COLS - 1).fill('')]);
    }
  });
  body.push(fillerRow(COLS));
  const fillIdx = body.length - 1;
  body.push([
    { text: 'Total', bold: true, colSpan: 9, alignment: 'right', fontSize: C + 0.4 }, '', '', '', '', '', '', '', '',
    tc(amt(sums.freight), 'right', { bold: true }), tc(amt(sums.loading), 'right', { bold: true }), tc(amt(sums.unloading), 'right', { bold: true }),
    tc(amt(sums.other), 'right', { bold: true }), tc(amt(sums.detention), 'right', { bold: true }),
    tc(money(inv.taxable_value), 'right', { bold: true }),
  ]);
  const base = itemLayout(body.length, { fillRow: fillIdx });
  const items = markFillTable({
    table: {
      headerRows: 1, dontBreakRows: true,
      // numbers and short fields size to their content (never wrap); Material and Route share the rest and wrap
      widths: ['auto', 'auto', 'auto', 'auto', '*', '*', 'auto', 'auto', 'auto', 'auto', 'auto', 'auto', 'auto', 'auto', 'auto'],
      body,
    },
    layout: {
      ...base,
      ...pad(2.4, 3),
      // a detail row belongs to the LR row above it: no line between them
      hLineWidth: (i: number) => (detailRows.has(i) ? 0 : base.hLineWidth(i)),
      paddingTop: (i: number) => (detailRows.has(i) ? 1 : 3),
      paddingBottom: (i: number) => (detailRows.has(i) ? 4 : 3),
    },
  } as ContentTable, fillIdx);

  // ---- charges & totals ----
  const sum = (k: string) => lines.reduce((s, l) => s + Number(l[k] ?? 0), 0);
  const charges: TableCell[][] = [
    kv('Freight charges', money(sum('freight_amount')), { alignment: 'right' }),
    ...(sum('loading_charges') + sum('unloading_charges') ? [kv('Loading / unloading', money(sum('loading_charges') + sum('unloading_charges')), { alignment: 'right' })] : []),
    ...(sum('detention_charges') ? [kv('Detention charges', money(sum('detention_charges')), { alignment: 'right' })] : []),
    ...(sum('other_charges') ? [kv('Other charges', money(sum('other_charges')), { alignment: 'right' })] : []),
  ];
  const tot = (label: string, v: unknown, strong = false): TableCell[] => [
    { text: label, alignment: 'right', fontSize: strong ? 10.5 : 9, bold: strong },
    { text: money(v as number), alignment: 'right', fontSize: strong ? 10.5 : 9, bold: strong },
  ];
  const totals: TableCell[][] = [
    tot('Taxable amount', inv.taxable_value, true),
    ...(inv.tax_type === 'intra' ? [tot(`CGST @ ${Number(inv.cgst_rate)}%`, inv.cgst_amount), tot(`SGST @ ${Number(inv.sgst_rate)}%`, inv.sgst_amount)] : []),
    ...(inv.tax_type === 'inter' ? [tot(`IGST @ ${Number(inv.igst_rate)}%`, inv.igst_amount)] : []),
    ...(rcm ? [[{ text: 'GST payable by recipient under reverse charge', colSpan: 2, alignment: 'right', fontSize: 8, italics: true }, ''] as TableCell[]] : []),
    ...(inv.tax_type === 'exempt' ? [[{ text: 'GST: exempt / not applicable', colSpan: 2, alignment: 'right', fontSize: 8, italics: true }, ''] as TableCell[]] : []),
    ...(Number(inv.round_off) ? [tot('Round off', inv.round_off)] : []),
  ];
  const grand: Content = {
    table: { widths: ['*', 'auto'], body: [[
      { text: 'GRAND TOTAL (₹)', bold: true, color: '#fff', fontSize: 11 }, { text: money(inv.grand_total), bold: true, color: '#fff', fontSize: 12, alignment: 'right' },
    ]] },
    layout: { ...layoutNone, ...pad(6, 5), fillColor: () => NAVY },
    margin: [0, 4, 0, 0],
  };

  const bank = bankLines(co);
  const terms: TableCell[][] = [
    ...(has(inv.payment_terms) ? [kv('Payment terms', inv.payment_terms)] : []),
    kv('Due date', dmy(inv.due_date), { bold: true }),
    ...(has(inv.notes) ? [kv('Notes', inv.notes)] : []),
  ];

  const closing: Content = {
    unbreakable: true,
    stack: join(
      {
        table: { widths: ['*', 215], body: [[
          { stack: [sectionTitle('Charges'), { table: { widths: ['*', 'auto'], body: charges }, layout: layoutRows },
            { text: [{ text: 'Amount in words: ', bold: true, color: NAVY }, { text: inv.amount_in_words ?? amountInWords(Number(inv.grand_total)), bold: true }], fontSize: 9, margin: [0, 5, 0, 0] }] },
          { stack: [{ table: { widths: ['*', 'auto'], body: totals }, layout: layoutRows }, grand] },
        ]] },
        layout: layoutBox,
      },
      {
        table: { widths: ['*', '*'], body: [[
          bank.length ? { stack: [sectionTitle('Bank details'), { table: { widths: [76, '*'], body: bank }, layout: layoutRows }] }
            : { stack: [sectionTitle('Bank details'), { text: 'Add bank details in Settings, Bank & GST tab to print them here.', fontSize: 8, italics: true, color: MUTED }] },
          { stack: [sectionTitle('Payment'), { table: { widths: [76, '*'], body: terms }, layout: layoutRows }] },
        ]] },
        layout: layoutBox,
      },
      {
        table: { widths: ['*', 215], body: [[
          { stack: [sectionTitle('Declaration'), { text: blank(co.invoice_declaration) || 'Certified that the particulars given above are true and correct.', fontSize: 8.4 },
            ...(has(co.invoice_terms) ? [{ text: 'Terms & conditions', bold: true, fontSize: 8, margin: [0, 6, 0, 1] as M }, { text: co.invoice_terms, fontSize: 7.6, color: '#4a5266' }] : [])] },
          signatureBox(co, opts.signature),
        ]] },
        layout: layoutBox,
      },
    ),
  };

  return {
    pageSize: 'A4',
    pageMargins: PORTRAIT_MARGINS,
    info: { title: `Invoice ${inv.invoice_number}`, author: blank(co.company_name), subject: 'Tax Invoice' },
    defaultStyle: { font: 'Roboto', fontSize: 9, lineHeight: 1.12, color: INK },
    footer: footer(`Invoice ${inv.invoice_number} · ${blank(co.company_name)} · This is a computer generated invoice`, PORTRAIT_MARGINS[0]),
    content: [
      ...join(
        header(co, opts.logo, null, { blessing: true, nameSize: 17 }),
        band,
        info,
        { table: { widths: ['*'], body: [[billTo]] }, layout: layoutBox },
        items,
      ),
      fillTableEnd(),
      { ...(closing as object), margin: [0, -0.7, 0, 0] } as Content,
      fillEnd(),
    ],
  };
}

// ======================================================================
// PAYMENT RECEIPT (A4 portrait)
// ======================================================================
export function receiptDoc(p: Any, co: Co, opts: { logo?: string | null; signature?: string | null } = {}): TDocumentDefinitions {
  const allocs: Any[] = p.allocations ?? [];
  const total = Number(p.amount) + Number(p.tds_amount ?? 0);
  const band = titleBand('PAYMENT RECEIPT',
    { text: [{ text: 'Receipt No. ', color: MUTED }, { text: blank(p.receipt_number) || '—', bold: true, color: NAVY }] },
    p.status === 'cancelled' ? { text: 'CANCELLED', bold: true, color: '#c0392b' } : { text: `Date ${dmy(p.payment_date)}` });
  const body: TableCell[][] = [
    [th('Against invoice'), th('Invoice date'), th('Invoice total (₹)', 'right'), th('Adjusted (₹)', 'right')],
    ...(allocs.length ? allocs.map((a) => [{ text: blank(a.invoice_number), bold: true }, dmy(a.invoice_date), { text: money(a.grand_total), alignment: 'right' as const }, { text: money(a.amount), alignment: 'right' as const }] as TableCell[])
      : [[{ text: 'Advance / on account (not yet adjusted against an invoice)', colSpan: 4, italics: true }, '', '', ''] as TableCell[]]),
    fillerRow(4),
    [{ text: 'Total adjusted', bold: true, colSpan: 3, alignment: 'right' }, '', '', { text: money(allocs.reduce((s, a) => s + Number(a.amount ?? 0), 0)), bold: true, alignment: 'right' }],
  ];
  const fillIdx = body.length - 2;
  return {
    pageSize: 'A4', pageMargins: PORTRAIT_MARGINS,
    info: { title: `Receipt ${p.receipt_number ?? ''}`, author: blank(co.company_name) },
    defaultStyle: { font: 'Roboto', fontSize: 9.5, lineHeight: 1.12, color: INK },
    footer: footer(`Receipt ${p.receipt_number ?? ''} · ${blank(co.company_name)} · Computer generated receipt`, PORTRAIT_MARGINS[0]),
    content: [
      ...join(
        header(co, opts.logo, null, { nameSize: 17 }),
        band,
        { table: { widths: ['*', '*', '*', '*'], body: [
          [cell('Receipt No.', p.receipt_number, { bold: true, fontSize: 11, color: NAVY }), cell('Date', dmy(p.payment_date), { bold: true }), cell('Mode', p.mode), cell('Reference / cheque / UTR', p.reference_no)],
        ] }, layout: layoutBox },
        { table: { widths: ['*', 190], body: [[
          { stack: [sectionTitle('Received with thanks from'), { text: blank(p.party_name) || '—', bold: true, fontSize: 13 }, ...(has(p.party_gstin) ? [{ text: `GSTIN: ${p.party_gstin}`, fontSize: 9 }] : []),
            { text: [{ text: 'Amount in words: ', bold: true }, amountInWords(Number(p.amount))], fontSize: 9.5, margin: [0, 8, 0, 0] }] },
          { stack: [
            { table: { widths: ['*', 'auto'], body: [
              kv('Amount received', `₹ ${money(p.amount)}`, { bold: true, alignment: 'right' }),
              kv('TDS deducted', Number(p.tds_amount) ? `₹ ${money(p.tds_amount)}` : '—', { alignment: 'right' }),
            ] }, layout: layoutRows },
            { table: { widths: ['*', 'auto'], body: [[{ text: 'TOTAL SETTLED', bold: true, color: '#fff' }, { text: `₹ ${money(total)}`, bold: true, color: '#fff', alignment: 'right', fontSize: 11 }]] },
              layout: { ...layoutNone, ...pad(6, 5), fillColor: () => NAVY }, margin: [0, 4, 0, 0] },
          ] },
        ]] }, layout: layoutBox },
        markFillTable({ table: { headerRows: 1, dontBreakRows: true, widths: ['*', 90, 110, 110], body }, layout: itemLayout(body.length, { fillRow: fillIdx }) } as ContentTable, fillIdx),
      ),
      {
        unbreakable: true, margin: [0, -0.7, 0, 0],
        table: { widths: ['*', 215], body: [[
          { stack: [sectionTitle('Remarks'), { text: blank(p.notes) || '—', fontSize: 9 },
            { text: 'Subject to realisation of cheque / bank transfer.', fontSize: 8, italics: true, color: MUTED, margin: [0, 8, 0, 0] }] },
          signatureBox(co, opts.signature),
        ]] },
        layout: layoutBox,
      },
      fillEnd(),
    ],
  };
}

// ======================================================================
// CREDIT / DEBIT NOTE (A4 portrait)
// ======================================================================
export function noteDoc(n: Any, co: Co, opts: { logo?: string | null; signature?: string | null } = {}): TDocumentDefinitions {
  const t = n.note_type === 'credit' ? 'CREDIT NOTE' : 'DEBIT NOTE';
  const gst = Number(n.cgst_amount ?? 0) + Number(n.sgst_amount ?? 0) + Number(n.igst_amount ?? 0);
  const body: TableCell[][] = [
    [th('Particulars'), th('Amount (₹)', 'right')],
    [{ text: [{ text: 'Reason: ', bold: true }, blank(n.reason) || '—'] }, { text: money(n.taxable_value), alignment: 'right' }],
    ...(Number(n.cgst_amount) ? [[{ text: 'CGST' }, { text: money(n.cgst_amount), alignment: 'right' as const }] as TableCell[]] : []),
    ...(Number(n.sgst_amount) ? [[{ text: 'SGST' }, { text: money(n.sgst_amount), alignment: 'right' as const }] as TableCell[]] : []),
    ...(Number(n.igst_amount) ? [[{ text: 'IGST' }, { text: money(n.igst_amount), alignment: 'right' as const }] as TableCell[]] : []),
    fillerRow(2),
    [{ text: 'Total', bold: true, alignment: 'right' }, { text: money(n.total), bold: true, alignment: 'right' }],
  ];
  const fillIdx = body.length - 2;
  return {
    pageSize: 'A4', pageMargins: PORTRAIT_MARGINS,
    info: { title: `${t} ${n.note_number}`, author: blank(co.company_name) },
    defaultStyle: { font: 'Roboto', fontSize: 9.5, lineHeight: 1.12, color: INK },
    footer: footer(`${t} ${n.note_number} · ${blank(co.company_name)}`, PORTRAIT_MARGINS[0]),
    content: [
      ...join(
        header(co, opts.logo, null, { nameSize: 17 }),
        titleBand(t, { text: [{ text: 'No. ', color: MUTED }, { text: blank(n.note_number), bold: true, color: NAVY }] },
          n.status === 'cancelled' ? { text: 'CANCELLED', bold: true, color: '#c0392b' } : { text: `Date ${dmy(n.note_date)}` }),
        { table: { widths: ['*', '*', '*'], body: [[
          cell('Note No.', n.note_number, { bold: true, color: NAVY }), cell('Date', dmy(n.note_date)),
          cell('Against invoice', n.invoice_number ? `${n.invoice_number}${n.invoice_date ? ` dt. ${dmy(n.invoice_date)}` : ''}` : '—'),
        ]] }, layout: layoutBox },
        { table: { widths: ['*'], body: [[{ stack: [sectionTitle('Party'), { text: blank(n.party_name) || '—', bold: true, fontSize: 12 }, ...(has(n.party_gstin) ? [{ text: `GSTIN: ${n.party_gstin}`, fontSize: 9 }] : [])] }]] }, layout: layoutBox },
        markFillTable({ table: { headerRows: 1, widths: ['*', 130], body }, layout: itemLayout(body.length, { fillRow: fillIdx }) } as ContentTable, fillIdx),
      ),
      {
        unbreakable: true, margin: [0, -0.7, 0, 0],
        table: { widths: ['*', 215], body: [[
          { stack: [{ text: [{ text: 'Amount in words: ', bold: true }, amountInWords(Number(n.total))], fontSize: 9.5 },
            { text: `GST included: ₹${money(gst)}`, fontSize: 8.5, color: MUTED, margin: [0, 4, 0, 0] }] },
          signatureBox(co, opts.signature),
        ]] },
        layout: layoutBox,
      },
      fillEnd(),
    ],
  };
}

// ======================================================================
// LEDGER STATEMENT (party or vendor)
// ======================================================================
function compactHeader(co: Co, logo: string | null | undefined, t: string, sub: string): Content[] {
  return join(header(co, logo, null, { nameSize: 15 }), titleBand(t, { text: '' }, { text: sub }));
}

export function ledgerDoc(l: Any, co: Co, kind: 'party' | 'vendor', opts: { logo?: string | null } = {}): TDocumentDefinitions {
  const who = kind === 'party' ? l.party : l.vendor;
  const t = kind === 'party' ? 'PARTY LEDGER' : 'VENDOR LEDGER';
  const balLabel = (b: number) => (kind === 'party' ? (b >= 0 ? `${money(b)} Dr` : `${money(-b)} Cr`) : (b >= 0 ? `${money(b)} Cr` : `${money(-b)} Dr`));
  const entries: Any[] = l.entries ?? [];
  const period = `${l.from ? dmy(l.from) : 'Beginning'} to ${l.to ? dmy(l.to) : 'Today'}`;
  const body: TableCell[][] = [
    [th('Date'), th('Type'), th('No.'), th('Particulars'), th('Debit (₹)', 'right'), th('Credit (₹)', 'right'), th('Balance (₹)', 'right')],
    [{ text: l.from ? dmy(l.from) : '' }, { text: 'Opening balance', bold: true, colSpan: 3 }, '', '', '', '', { text: balLabel(l.opening), alignment: 'right', bold: true }],
    ...entries.map((e) => [dmy(e.date), blank(e.type), blank(e.number), blank(e.description), { text: e.debit ? money(e.debit) : '', alignment: 'right' as const },
      { text: e.credit ? money(e.credit) : '', alignment: 'right' as const }, { text: balLabel(e.balance), alignment: 'right' as const }] as TableCell[]),
    [{ text: 'Total', bold: true, colSpan: 4, alignment: 'right' }, '', '', '', { text: money(l.totals?.debit), alignment: 'right', bold: true },
      { text: money(l.totals?.credit), alignment: 'right', bold: true }, { text: balLabel(l.closing), alignment: 'right', bold: true }],
  ];
  return {
    pageSize: 'A4', pageMargins: PORTRAIT_MARGINS,
    defaultStyle: { font: 'Roboto', fontSize: 8.8, lineHeight: 1.12, color: INK },
    info: { title: `${t} ${who?.name ?? ''}`, author: blank(co.company_name) },
    footer: footer(`${t} · ${who?.name ?? ''} · ${period} · ${blank(co.company_name)}`, PORTRAIT_MARGINS[0]),
    content: [
      ...join(
        ...compactHeader(co, opts.logo, `${t} STATEMENT`, period),
        { table: { widths: ['*', 'auto'], body: [[
          { stack: [sectionTitle(kind === 'party' ? 'Party' : 'Vendor'), { text: who?.name ?? '', bold: true, fontSize: 12 },
            { text: [blank(who?.address), who?.gstin ? `   GSTIN: ${who.gstin}` : ''].join(''), fontSize: 8.8 }] },
          { stack: [sectionTitle('Closing balance'), { text: `₹ ${balLabel(l.closing)}`, bold: true, fontSize: 13, color: NAVY, alignment: 'right' }] },
        ]] }, layout: layoutBox },
      ),
      { table: { headerRows: 1, dontBreakRows: true, widths: [54, 58, 62, '*', 66, 66, 78], body }, layout: itemLayout(body.length), margin: [0, 8, 0, 0] },
      {
        margin: [0, 10, 0, 0], fontSize: 9.5,
        text: kind === 'party'
          ? [{ text: 'Closing balance: ', bold: true }, l.closing >= 0 ? `₹${money(l.closing)} receivable from the party` : `₹${money(-l.closing)} advance held for the party (payable)`]
          : [{ text: 'Closing balance: ', bold: true }, l.closing >= 0 ? `₹${money(l.closing)} payable to the vendor` : `₹${money(-l.closing)} paid in advance (receivable)`],
      },
      { text: 'Please report any difference within 15 days of receiving this statement.', fontSize: 8, italics: true, color: MUTED, margin: [0, 4, 0, 0] },
    ],
  };
}

// ======================================================================
// GENERIC REPORT / REGISTER (LR register, trips, expenses, vendor bills, GST …)
// ======================================================================
export interface PdfCol { key: string; label: string; type?: 'text' | 'money' | 'number' | 'date' | 'weight' }
export function reportDoc(t: string, subtitle: string, columns: PdfCol[], rows: Any[], totals: Any | undefined, co: Co, note?: string, opts: { logo?: string | null } = {}): TDocumentDefinitions {
  const fmt = (c: PdfCol, v: unknown) => (v === null || v === undefined ? '' : c.type === 'money' ? money(v as number) : c.type === 'date' ? dmy(String(v)) : c.type === 'number' || c.type === 'weight' ? qtyFmt(v as number) : String(v));
  const right = (c: PdfCol) => c.type === 'money' || c.type === 'number' || c.type === 'weight';
  const landscape = columns.length > 6;
  const fontSize = columns.length > 12 ? 7 : columns.length > 9 ? 7.6 : 8.6;
  const margins = landscape ? LANDSCAPE_MARGINS : PORTRAIT_MARGINS;
  const body: TableCell[][] = [
    columns.map((c) => ({ ...(th(c.label, right(c) ? 'right' : 'left') as object), fontSize: fontSize - 0.4 } as TableCell)),
    ...rows.map((r) => columns.map((c) => ({ text: fmt(c, r[c.key]), alignment: right(c) ? 'right' : 'left' } as TableCell))),
    ...(totals ? [columns.map((c, i) => ({ text: i === 0 ? 'Total' : c.key in totals ? fmt(c, totals[c.key]) : '', bold: true, alignment: right(c) ? 'right' : 'left', fillColor: SOFT } as TableCell))] : []),
  ];
  if (!rows.length) body.splice(1, 0, [{ text: 'No records for the selected filters', colSpan: columns.length, italics: true, color: MUTED }, ...Array(columns.length - 1).fill('')]);
  return {
    pageSize: 'A4', pageOrientation: landscape ? 'landscape' : 'portrait', pageMargins: margins,
    defaultStyle: { font: 'Roboto', fontSize, lineHeight: 1.12, color: INK },
    info: { title: t, author: blank(co.company_name) },
    footer: footer(`${t}${subtitle ? ' · ' + subtitle : ''} · ${blank(co.company_name)}`, margins[0]),
    content: [
      ...compactHeader(co, opts.logo, t.toUpperCase(), subtitle || `Generated ${dmy(new Date().toISOString().slice(0, 10))}`),
      {
        table: {
          headerRows: 1, dontBreakRows: true,
          widths: columns.map((c) => (right(c) || c.type === 'date' ? 'auto' : '*')),
          body,
        },
        layout: { ...itemLayout(body.length), ...pad(4, 3.5) },
        margin: [0, 8, 0, 0],
      },
      { text: `${rows.length} record(s)`, fontSize: 8, color: MUTED, margin: [0, 5, 0, 0] },
      ...(note ? [{ text: note, fontSize: 7.8, italics: true, color: MUTED, margin: [0, 3, 0, 0] as M }] : []),
    ],
  };
}
