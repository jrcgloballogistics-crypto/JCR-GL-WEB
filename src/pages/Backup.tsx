import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { DatabaseBackup, Download, History, RotateCcw, ShieldAlert } from 'lucide-react';
import { errorMessage, fetchBlob, get, postRaw, saveBlob } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { Badge, Button, Card, Field, Input, Modal, PageHeader, Spinner } from '@/components/ui';

export function BackupPage() {
  const qc = useQueryClient();
  const log = useQuery({ queryKey: ['backup', 'log'], queryFn: () => get<any[]>('/backup/log') });
  const snaps = useQuery({ queryKey: ['backup', 'snapshots'], queryFn: () => get<any[]>('/backup/snapshots') });
  const [busy, setBusy] = useState<string | null>(null);
  const [restoreFile, setRestoreFile] = useState<File | null>(null);
  const [confirmText, setConfirmText] = useState('');
  const [restoreOpen, setRestoreOpen] = useState(false);

  const lastExport = log.data?.find((l) => l.kind === 'export' && l.status === 'completed');

  async function download(withFiles: boolean) {
    setBusy(withFiles ? 'full' : 'data');
    try {
      const blob = await fetchBlob(`/backup${withFiles ? '' : '?files=0'}`);
      const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
      saveBlob(blob, `sscr-backup-${withFiles ? 'full' : 'data'}-${stamp}.json`);
      toast.success(`Backup file generated (${(blob.size / 1048576).toFixed(2)} MB). Check that it appears in your Downloads folder, then copy it to a pen drive / Google Drive.`, { duration: 9000 });
      qc.invalidateQueries({ queryKey: ['backup'] });
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(null); }
  }

  async function restore() {
    if (!restoreFile) return;
    setBusy('restore');
    try {
      const text = await restoreFile.text();
      let parsed: any;
      try { parsed = JSON.parse(text); } catch { throw new Error('This file is not a valid backup file (not JSON)'); }
      if (parsed.format !== 'sscr-tms-backup') throw new Error('This file is not a backup from this system');
      const r = await postRaw<{ counts: Record<string, number> }>('/backup/restore?confirm=REPLACE-ALL-DATA', text);
      toast.success(`Restore completed: ${Object.values(r.counts).reduce((a, b) => a + b, 0)} records loaded. An automatic copy of the previous data was kept.`, { duration: 9000 });
      setRestoreOpen(false); setConfirmText(''); setRestoreFile(null);
      qc.invalidateQueries();
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(null); }
  }

  return (
    <div className="space-y-5">
      <PageHeader title="Backup & restore" subtitle="Download a complete copy of all business data and documents, and restore it if ever needed." />
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <Card title="Download backup">
          <p className="mb-3 text-sm text-slate-600">One file with every party, vehicle, LR, invoice, payment, expense, setting, change history and (full backup) all uploaded documents.</p>
          <div className="flex flex-wrap gap-2">
            <Button loading={busy === 'full'} icon={<DatabaseBackup className="h-4 w-4" />} onClick={() => download(true)}>Full backup (with documents)</Button>
            <Button variant="outline" loading={busy === 'data'} icon={<Download className="h-4 w-4" />} onClick={() => download(false)}>Data only (smaller)</Button>
          </div>
          <p className="mt-3 text-sm">Last backup generated: {lastExport ? <strong>{formatDateTime(lastExport.created_at)}</strong> : <Badge tone="amber">never</Badge>}</p>
          <p className="mt-1 text-xs text-slate-500">“Generated” means the server produced the file. Saving it safely is up to you: keep copies off this computer (pen drive, Google Drive). Recommended: weekly, and before any big import.</p>
        </Card>
        <Card title="Restore from a backup file">
          <p className="mb-3 flex gap-2 rounded-lg bg-red-50 p-3 text-sm text-red-800"><ShieldAlert className="h-4 w-4 shrink-0" /> Restore REPLACES all current data with the backup’s data. A safety copy of the current data is saved automatically first (see “Automatic safety copies”).</p>
          <Field label="Backup file (.json)"><input type="file" accept="application/json,.json" className="input" onChange={(e) => setRestoreFile(e.target.files?.[0] ?? null)} /></Field>
          <Button className="mt-3" variant="danger" disabled={!restoreFile} icon={<RotateCcw className="h-4 w-4" />} onClick={() => setRestoreOpen(true)}>Restore…</Button>
        </Card>
      </div>

      <Card title="Automatic safety copies" actions={<History className="h-4 w-4 text-slate-400" />}>
        <p className="mb-2 text-xs text-slate-500">Taken automatically before every restore and every Excel import (data only; the last 10 are kept).</p>
        {snaps.isLoading ? <Spinner /> : !snaps.data?.length ? <p className="text-sm text-slate-500">None yet.</p> : (
          <ul className="divide-y divide-slate-100 text-sm">
            {snaps.data.map((s) => (
              <li key={s.id} className="flex items-center justify-between py-2">
                <span>{formatDateTime(s.created_at)} · {s.reason} · {s.rows} records</span>
                <Button size="sm" variant="outline" icon={<Download className="h-4 w-4" />} onClick={async () => { try { saveBlob(await fetchBlob(`/backup/snapshots/${s.id}`), `sscr-snapshot-${s.id}.json`); } catch (e) { toast.error(errorMessage(e)); } }}>Download</Button>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card title="Backup log">
        {log.isLoading ? <Spinner /> : !log.data?.length ? <p className="text-sm text-slate-500">No backups yet.</p> : (
          <ul className="divide-y divide-slate-100 text-sm">
            {log.data.map((l) => (
              <li key={l.id} className="flex flex-wrap justify-between gap-2 py-2">
                <span>{formatDateTime(l.created_at)} · {l.kind}</span>
                <span><Badge tone={l.status === 'completed' ? 'green' : 'red'}>{l.status}</Badge> <span className="text-xs text-slate-500">{l.details?.rows ? `${l.details.rows} records` : ''}{l.details?.bytes ? ` · ${(l.details.bytes / 1048576).toFixed(2)} MB` : ''}{l.details?.error ? ` · ${l.details.error}` : ''}</span></span>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card title="If this computer fails: recovery steps">
        <ol className="list-decimal space-y-1 pl-5 text-sm text-slate-700">
          <li>Install the app on the new computer (docs/SETUP.md, steps 1–4).</li>
          <li>If you use Supabase, your data is already safe in the cloud: just put the same <code>DATABASE_URL</code> in <code>.env</code> and start. Done.</li>
          <li>Otherwise (or if the database itself is lost): start with an empty database, open this page, choose your latest full backup file and Restore.</li>
          <li>Check the dashboard totals and the last LR / invoice numbers match what you expect.</li>
        </ol>
        <p className="mt-2 text-xs text-slate-500">Full details: docs/BACKUP.md (including Supabase dashboard backups and pg_dump).</p>
      </Card>

      <Modal open={restoreOpen} onClose={() => setRestoreOpen(false)} title="Replace all data with this backup?" size="md"
        footer={<><Button variant="outline" onClick={() => setRestoreOpen(false)}>Cancel</Button><Button variant="danger" loading={busy === 'restore'} disabled={confirmText !== 'RESTORE'} onClick={restore}>Restore now</Button></>}>
        <p className="text-sm text-slate-600">File: <strong>{restoreFile?.name}</strong>. All current records will be replaced. A safety copy of the current data is taken first.</p>
        <Field label='Type RESTORE to confirm' className="mt-3"><Input value={confirmText} onChange={(e) => setConfirmText(e.target.value)} /></Field>
      </Modal>
    </div>
  );
}
