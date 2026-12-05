import { useQuery } from '@tanstack/react-query';
import { get, fetchBlob } from './api';
import type { CompanySettings, DocumentSequence } from './types';
import { companyForDocument } from '@shared/company';

export function useCompanySettings() {
  return useQuery({ queryKey: ['settings'], queryFn: () => get<CompanySettings>('/settings'), staleTime: 5 * 60_000 });
}

export function useDocumentSequences() {
  return useQuery({ queryKey: ['sequences'], queryFn: () => get<(DocumentSequence & { next_suggestion: string })[]>('/settings/sequences') });
}

export function formatSequence(s: Pick<DocumentSequence, 'prefix' | 'suffix' | 'next_number' | 'padding'>): string {
  return s.prefix + String(s.next_number).padStart(s.padding, '0') + s.suffix;
}

const cache = new Map<string, Promise<string | null>>();
/** Data URL of a stored image (logo / signature) for <img> and PDFs. */
export function imageDataUrl(fileId?: string | null): Promise<string | null> {
  if (!fileId) return Promise.resolve(null);
  if (!cache.has(fileId)) {
    cache.set(fileId, fetchBlob(`/files/${fileId}`).then((b) => new Promise<string | null>((res) => {
      const r = new FileReader();
      r.onload = () => res(String(r.result));
      r.onerror = () => res(null);
      r.readAsDataURL(b);
    })).catch(() => null));
  }
  return cache.get(fileId)!;
}

export function useImage(fileId?: string | null) {
  return useQuery({ queryKey: ['image', fileId], queryFn: () => imageDataUrl(fileId), enabled: !!fileId, staleTime: Infinity });
}

/**
 * Company details for a printed document: the details saved with the document (if any),
 * completed from the CURRENT settings (e.g. bank details added later). Never hard-coded.
 */
export async function companyFor(snapshot?: unknown): Promise<Record<string, any>> {
  const current = await get<CompanySettings>('/settings');
  return companyForDocument(current as unknown as Record<string, unknown>, snapshot);
}

/** Logo and signature images (as data URLs) for a company record. */
export async function companyImages(co: Record<string, any>) {
  const [logo, signature] = await Promise.all([imageDataUrl(co.logo_file_id), imageDataUrl(co.signature_file_id)]);
  return { logo, signature };
}
