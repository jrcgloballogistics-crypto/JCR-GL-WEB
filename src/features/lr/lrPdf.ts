import type { TDocumentDefinitions } from 'pdfmake/interfaces';
import { lrDoc } from '@shared/pdf';
import { get } from '@/lib/api';
import { companyFor, companyImages } from '@/lib/settings';
import { parseSnapshot } from '@shared/company';
import { vehicleFmt, dmy } from '@shared/format';

/** LR PDF from the saved record: company details as issued, completed from current Settings. */
export async function buildLrPdf(lr: any, copies?: string[]): Promise<TDocumentDefinitions> {
  const co = await companyFor(lr.company_snapshot);
  const { logo, signature } = await companyImages(co);
  return lrDoc({ ...lr, company_snapshot: co }, { logo, signature, copies });
}

/** Several LRs in one PDF (bulk print). */
export async function buildBulkLrPdf(ids: string[], copies?: string[]): Promise<TDocumentDefinitions> {
  const docs: TDocumentDefinitions[] = [];
  for (const id of ids) docs.push(await buildLrPdf(await get(`/lrs/${id}`), copies));
  const first = docs[0];
  const content: any[] = [];
  docs.forEach((d, i) => {
    const c = Array.isArray(d.content) ? [...d.content] : [d.content];
    if (i > 0 && c.length) c[0] = { ...(c[0] as object), pageBreak: 'before' } as any;
    content.push(...c);
  });
  return { ...first, footer: undefined, info: { title: `${ids.length} LRs` }, content };
}

export function lrShareMessage(lr: any) {
  const co = parseSnapshot(lr.company_snapshot) ?? {};
  return [
    co.company_name ? `*${co.company_name}*` : '',
    `Consignment note / LR`,
    `GR No: *${lr.lr_number}*  Date: ${dmy(lr.lr_date)}`,
    `Vehicle: ${vehicleFmt(lr.vehicle_number)}`,
    `From ${lr.loading_station ?? ''} to ${lr.delivery_station ?? ''}`,
    `Consignor: ${lr.consignor_name ?? ''}`,
    `Consignee: ${lr.consignee_name ?? ''}`,
    lr.eway_bill_no ? `E-way bill: ${lr.eway_bill_no}` : '',
    lr.charged_weight ? `Charged weight: ${lr.charged_weight} ${lr.charged_weight_unit}` : '',
    `PDF attached.`,
    co.phones ? `Contact: ${co.phones}` : '',
  ].filter(Boolean).join('\n');
}
