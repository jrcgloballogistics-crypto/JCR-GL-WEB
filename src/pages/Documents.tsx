import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { FolderOpen, Plus, Search } from 'lucide-react';
import { get } from '@/lib/api';
import { Button, Card, EmptyState, PageHeader, Select, Spinner } from '@/components/ui';
import { useDebounced } from '@/features/masters/MasterPage';
import { DOC_CATEGORIES, DocumentList, UploadDocumentModal, type DocRow } from '@/features/documents/DocumentsPanel';

export function DocumentsPage() {
  const qc = useQueryClient();
  const [q, setQ] = useState('');
  const [category, setCategory] = useState('');
  const [open, setOpen] = useState(false);
  const dq = useDebounced(q);
  const { data, isLoading } = useQuery({ queryKey: ['documents', 'all', dq, category], queryFn: () => get<DocRow[]>('/documents', { q: dq, category }) });
  return (
    <div>
      <PageHeader title="Documents" subtitle="All attached files: insurance, permits, PUC, licences, vendor bills, payment proofs and more. Files are stored inside the database, so they are part of every backup."
        actions={<Button icon={<Plus className="h-4 w-4" />} onClick={() => setOpen(true)}>Upload document</Button>} />
      <Card bodyClassName="p-0">
        <div className="flex flex-col gap-2 border-b border-slate-100 p-4 sm:flex-row">
          <div className="relative flex-1"><Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input className="input pl-9" placeholder="Title, number, file name, party, vehicle, LR…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search documents" /></div>
          <Select className="sm:w-56" value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Category"><option value="">All categories</option>{DOC_CATEGORIES.map((c) => <option key={c}>{c}</option>)}</Select>
        </div>
        <div className="p-3">
          {isLoading ? <Spinner /> : !data?.length ? <EmptyState icon={<FolderOpen className="h-6 w-6" />} title="No documents" text="Upload here, or attach from a vehicle, driver, party, LR, invoice, receipt or expense." />
            : <DocumentList docs={data} showLinks onDeleted={() => qc.invalidateQueries({ queryKey: ['documents'] })} />}
        </div>
      </Card>
      <UploadDocumentModal open={open} onClose={() => setOpen(false)} link={{}} onSaved={() => qc.invalidateQueries({ queryKey: ['documents'] })} />
    </div>
  );
}
