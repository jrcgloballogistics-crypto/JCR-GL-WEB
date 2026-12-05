/**
 * Browser PDF output. pdfmake (+ Roboto fonts, ~2 MB) is loaded only when a
 * document is printed / downloaded, so normal pages stay fast.
 * Every document is first fitted to the A4 page (shared/pdfFit.ts): closing blocks
 * (totals, bank details, signatures) sit at the bottom of the sheet.
 */
import type { TDocumentDefinitions } from 'pdfmake/interfaces';
import { fitToPage } from '@shared/pdfFit';

let loader: Promise<any> | null = null;
function pdfMake() {
  if (!loader) {
    loader = Promise.all([import('pdfmake/build/pdfmake'), import('pdfmake/build/vfs_fonts')]).then(([pm, fonts]: any[]) => {
      const p = pm.default ?? pm;
      const vfs = fonts.default?.pdfMake?.vfs ?? fonts.default?.vfs ?? fonts.default ?? fonts.vfs;
      p.vfs = vfs;
      return p;
    });
  }
  return loader;
}

/** Lays a document out once (no file is produced) so its page positions can be measured. */
async function layoutOnce(doc: TDocumentDefinitions) {
  const p = await pdfMake();
  await new Promise<void>((resolve) => p.createPdf(doc).getBuffer(() => resolve()));
}

export async function pdfBlob(doc: TDocumentDefinitions): Promise<Blob> {
  const p = await pdfMake();
  let final = doc;
  try {
    final = (await fitToPage(doc, layoutOnce)).doc;
  } catch {
    final = doc; // fitting is cosmetic: never block printing because of it
  }
  return new Promise((resolve) => p.createPdf(final).getBlob((b: Blob) => resolve(b)));
}

export async function openPdf(doc: TDocumentDefinitions) {
  // open the tab synchronously-ish to avoid pop-up blockers, then fill it
  const w = window.open('', '_blank');
  const blob = await pdfBlob(doc);
  const url = URL.createObjectURL(blob);
  if (w) w.location.href = url; else window.location.href = url;
  setTimeout(() => URL.revokeObjectURL(url), 120_000);
}

export async function downloadPdf(doc: TDocumentDefinitions, fileName: string) {
  const blob = await pdfBlob(doc);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName.endsWith('.pdf') ? fileName : `${fileName}.pdf`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

export async function printPdf(doc: TDocumentDefinitions) {
  const blob = await pdfBlob(doc);
  const url = URL.createObjectURL(blob);
  const frame = document.createElement('iframe');
  frame.style.position = 'fixed';
  frame.style.right = '0';
  frame.style.bottom = '0';
  frame.style.width = '0';
  frame.style.height = '0';
  frame.style.border = '0';
  frame.src = url;
  frame.onload = () => {
    try { frame.contentWindow?.focus(); frame.contentWindow?.print(); } catch { window.open(url, '_blank'); }
    setTimeout(() => { frame.remove(); URL.revokeObjectURL(url); }, 120_000);
  };
  document.body.appendChild(frame);
}

export type ShareResult = 'shared' | 'cancelled' | 'opened-whatsapp';

/**
 * WhatsApp sharing.
 * - Phones (Web Share API with files): opens the share sheet with the actual PDF attached;
 *   the user picks WhatsApp and presses send themselves.
 * - Desktop: downloads the PDF and opens WhatsApp with the message text; the user attaches the downloaded PDF.
 * Never reports a message as "sent". Only WhatsApp knows that.
 */
export async function shareOnWhatsApp(doc: TDocumentDefinitions, fileName: string, message: string, phone?: string | null): Promise<ShareResult> {
  const name = fileName.endsWith('.pdf') ? fileName : `${fileName}.pdf`;
  const blob = await pdfBlob(doc);
  const file = new File([blob], name, { type: 'application/pdf' });
  const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean };
  if (nav.canShare && nav.canShare({ files: [file] })) {
    try {
      await nav.share({ files: [file], text: message, title: name });
      return 'shared';
    } catch (e) {
      if ((e as Error).name === 'AbortError') return 'cancelled';
    }
  }
  await downloadPdf(doc, name);
  const digits = (phone ?? '').replace(/\D/g, '');
  const to = digits.length === 10 ? `91${digits}` : digits.length === 12 && digits.startsWith('91') ? digits : '';
  window.open(`https://wa.me/${to}?text=${encodeURIComponent(message)}`, '_blank', 'noopener');
  return 'opened-whatsapp';
}
