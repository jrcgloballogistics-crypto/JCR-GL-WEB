import { invoiceDoc, noteDoc, receiptDoc } from '@shared/pdf';
import { dmy, money } from '@shared/format';
import { parseSnapshot } from '@shared/company';
import { companyFor, companyImages } from '@/lib/settings';

/** Invoice PDF: company details as issued, completed from current Settings (bank details, logo …). */
export async function buildInvoicePdf(inv: any, copyLabel?: string) {
  const co = await companyFor(inv.company_snapshot);
  const { logo, signature } = await companyImages(co);
  return invoiceDoc({ ...inv, company_snapshot: co }, { logo, signature, copyLabel });
}

export async function buildReceiptPdf(p: any) {
  const co = await companyFor();
  const { logo, signature } = await companyImages(co);
  return receiptDoc(p, co, { logo, signature });
}

export async function buildNotePdf(n: any) {
  const co = await companyFor();
  const { logo, signature } = await companyImages(co);
  return noteDoc(n, co, { logo, signature });
}

export function invoiceMessage(inv: any) {
  const co = parseSnapshot(inv.company_snapshot) ?? {};
  return [
    co.company_name ? `*${co.company_name}*` : '',
    `Tax Invoice *${inv.invoice_number}* dated ${dmy(inv.invoice_date)}`,
    `Party: ${inv.party_name}`,
    `LR: ${(inv.lines ?? []).map((l: any) => l.lr_number).filter(Boolean).join(', ') || '—'}`,
    `Amount: ₹${money(inv.grand_total)}${Number(inv.balance) > 0 && Number(inv.balance) < Number(inv.grand_total) ? ` (balance ₹${money(inv.balance)})` : ''}`,
    inv.due_date ? `Due by: ${dmy(inv.due_date)}` : '',
    co.bank_account_no ? `Bank: ${co.bank_name ?? ''} A/c ${co.bank_account_no} IFSC ${co.bank_ifsc ?? ''}` : '',
    co.bank_upi_id ? `UPI: ${co.bank_upi_id}` : '',
    'Invoice PDF attached.',
  ].filter(Boolean).join('\n');
}

export function receiptMessage(p: any, company: string) {
  return [company ? `*${company}*` : '', `Payment receipt ${p.receipt_number ?? ''} dated ${dmy(p.payment_date)}`, `Received ₹${money(p.amount)} from ${p.party_name} (${p.mode}${p.reference_no ? `, ref ${p.reference_no}` : ''}).`, 'Thank you. Receipt PDF attached.'].filter(Boolean).join('\n');
}
