import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Download, Eye, FileText, Paperclip, Plus, Trash2, Upload } from 'lucide-react';
import { del, errorMessage, fetchBlob, get, post, saveBlob, uploadFile } from '@/lib/api';
import { formatDate } from '@/lib/format';
import { Badge, Button, ConfirmDialog, Field, Input, Modal, Select, Spinner, Textarea } from '@/components/ui';

export const DOC_CATEGORIES = ['LR document', 'Invoice', 'E-way bill', 'Vehicle insurance', 'Fitness certificate', 'Permit', 'PUC', 'RC',
  'Driver licence', 'Vendor bill', 'Payment proof', 'Company document', 'Other'];

export interface DocRow {
  id: string; file_id: string; category: string; title: string; doc_number: string | null; doc_date: string | null; expiry_date: string | null;
  file_name: string; mime_type: string; size_bytes: number; created_at: string; notes: string | null;
  party_name?: string | null; vehicle_number?: string | null; driver_name?: string | null; vendor_name?: string | null; lr_number?: string | null;
  invoice_number?: string | null; receipt_number?: string | null; trip_number?: string | null;
}

export async function previewFile(fileId: string) {
  const w = window.open('', '_blank');
  try {
    const blob = await fetchBlob(`/files/${fileId}`);
    const url = URL.createObjectURL(blob);
    if (w) w.location.href = url; else window.open(url, '_blank');
    setTimeout(() => URL.revokeObjectURL(url), 120_000);
  } catch (e) {
    w?.close();
    toast.error(errorMessage(e));
  }
}

export async function downloadFile(fileId: string, name: string) {
  try { saveBlob(await fetchBlob(`/files/${fileId}?download=1`), name); } catch (e) { toast.error(errorMessage(e)); }
}

export function UploadDocumentModal({ open, onClose, link, defaultCategory, onSaved }: {
  open: boolean; onClose: () => void; link: Record<string, string>; defaultCategory?: string; onSaved: () => void;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [category, setCategory] = useState(defaultCategory ?? 'Other');
  const [title, setTitle] = useState('');
  const [docNumber, setDocNumber] = useState('');
  const [docDate, setDocDate] = useState('');
  const [expiry, setExpiry] = useState('');
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);

  async function save() {
    if (!file) return toast.error('Choose a file (PDF, JPG, PNG or WEBP)');
    if (file.size > 10 * 1024 * 1024) return toast.error('File is larger than 10 MB');
    setBusy(true);
    try {
      const f = await uploadFile(file);
      await post('/documents', { file_id: f.id, category, title: title || file.name, doc_number: docNumber, doc_date: docDate, expiry_date: expiry, notes, ...link });
      toast.success('Document saved');
      setFile(null); setTitle(''); setDocNumber(''); setDocDate(''); setExpiry(''); setNotes('');
      onSaved();
      onClose();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open={open} onClose={onClose} title="Attach document" size="lg"
      footer={<><Button variant="outline" onClick={onClose}>Cancel</Button><Button loading={busy} icon={<Upload className="h-4 w-4" />} onClick={save}>Upload & save</Button></>}>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label="File" required hint="PDF, JPG, PNG or WEBP. Size limit is set in Settings → Documents." className="sm:col-span-2">
          <input type="file" accept="application/pdf,image/png,image/jpeg,image/webp" className="input" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        </Field>
        <Field label="Category" required>
          <Select value={category} onChange={(e) => setCategory(e.target.value)}>{DOC_CATEGORIES.map((c) => <option key={c}>{c}</option>)}</Select>
        </Field>
        <Field label="Title"><Input value={title} placeholder={file?.name ?? 'e.g. Insurance policy 2026-27'} onChange={(e) => setTitle(e.target.value)} /></Field>
        <Field label="Document number"><Input value={docNumber} onChange={(e) => setDocNumber(e.target.value)} /></Field>
        <Field label="Document date"><Input type="date" value={docDate} onChange={(e) => setDocDate(e.target.value)} /></Field>
        <Field label="Valid till / expiry"><Input type="date" value={expiry} onChange={(e) => setExpiry(e.target.value)} /></Field>
        <Field label="Notes" className="sm:col-span-2"><Textarea value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
      </div>
    </Modal>
  );
}

export function DocumentList({ docs, onDeleted, showLinks }: { docs: DocRow[]; onDeleted: () => void; showLinks?: boolean }) {
  const [deleting, setDeleting] = useState<DocRow | null>(null);
  const [busy, setBusy] = useState(false);
  async function remove() {
    if (!deleting) return;
    setBusy(true);
    try { await del(`/documents/${deleting.id}`); toast.success('Document deleted'); setDeleting(null); onDeleted(); }
    catch (e) { toast.error(errorMessage(e)); }
    finally { setBusy(false); }
  }
  return (
    <>
      <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200">
        {docs.map((d) => (
          <li key={d.id} className="flex items-start gap-3 p-3 text-sm">
            <FileText className="mt-0.5 h-5 w-5 shrink-0 text-navy-600" />
            <div className="min-w-0 flex-1">
              <div className="font-medium text-slate-800">{d.title} <Badge>{d.category}</Badge></div>
              <div className="text-xs text-slate-500">
                {[d.doc_number && `No. ${d.doc_number}`, d.doc_date && formatDate(d.doc_date), d.expiry_date && `valid till ${formatDate(d.expiry_date)}`,
                  `${(d.size_bytes / 1024).toFixed(0)} KB`, `uploaded ${formatDate(d.created_at.slice(0, 10))}`].filter(Boolean).join(' · ')}
              </div>
              {showLinks && (
                <div className="text-xs text-navy-700">
                  {[d.party_name, d.vehicle_number, d.driver_name, d.vendor_name, d.lr_number && `LR ${d.lr_number}`, d.invoice_number && `Inv ${d.invoice_number}`,
                    d.receipt_number && `Rcpt ${d.receipt_number}`, d.trip_number].filter(Boolean).join(' · ')}
                </div>
              )}
            </div>
            <div className="flex gap-1">
              <Button size="sm" variant="ghost" title="Preview" icon={<Eye className="h-4 w-4" />} onClick={() => previewFile(d.file_id)} />
              <Button size="sm" variant="ghost" title="Download" icon={<Download className="h-4 w-4" />} onClick={() => downloadFile(d.file_id, d.file_name)} />
              <Button size="sm" variant="ghost" title="Delete" icon={<Trash2 className="h-4 w-4 text-red-500" />} onClick={() => setDeleting(d)} />
            </div>
          </li>
        ))}
      </ul>
      <ConfirmDialog open={!!deleting} danger loading={busy} title="Delete document?" confirmLabel="Delete" onClose={() => setDeleting(null)} onConfirm={remove}
        message={<>“{deleting?.title}” will be removed. Take a backup first if you may need it later (Backup page).</>} />
    </>
  );
}

/** Documents attached to one record (vehicle, party, LR …). */
export function DocumentsPanel({ link, defaultCategory }: { link: Record<string, string>; defaultCategory?: string }) {
  const qc = useQueryClient();
  const key = ['documents', link];
  const { data, isLoading } = useQuery({ queryKey: key, queryFn: () => get<DocRow[]>('/documents', link) });
  const [open, setOpen] = useState(false);
  const refresh = () => qc.invalidateQueries({ queryKey: ['documents'] });
  return (
    <section>
      <div className="mb-2 flex items-center justify-between">
        <h3 className="flex items-center gap-2 text-sm font-semibold text-navy-900"><Paperclip className="h-4 w-4" /> Documents</h3>
        <Button size="sm" variant="secondary" icon={<Plus className="h-3.5 w-3.5" />} onClick={() => setOpen(true)}>Attach</Button>
      </div>
      {isLoading ? <Spinner /> : data?.length ? <DocumentList docs={data} onDeleted={refresh} /> : <p className="text-sm text-slate-500">No documents attached.</p>}
      <UploadDocumentModal open={open} onClose={() => setOpen(false)} link={link} defaultCategory={defaultCategory} onSaved={refresh} />
    </section>
  );
}
