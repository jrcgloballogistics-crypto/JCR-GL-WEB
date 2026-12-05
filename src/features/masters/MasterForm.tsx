import { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { AlertTriangle } from 'lucide-react';
import { errorMessage, get, post, put } from '@/lib/api';
import { STATES, formatVehicleNo } from '@/lib/india';
import { Button, Field, Input, Modal, Select, Textarea } from '@/components/ui';
import { Combobox } from '@/components/Combobox';
import type { FieldDef, FormValues, MasterConfig } from './types';

function toFormValues(fields: FieldDef[], row?: Record<string, unknown> | null): FormValues {
  const v: FormValues = {};
  for (const f of fields) {
    const raw = row?.[f.name];
    v[f.name] = raw === null || raw === undefined ? '' : String(raw);
  }
  return v;
}

export function toPayload(fields: FieldDef[], values: FormValues): Record<string, unknown> {
  const p: Record<string, unknown> = {};
  for (const f of fields) {
    let s = (values[f.name] ?? '').trim();
    if (f.upper) s = s.toUpperCase();
    p[f.name] = s === '' ? null : f.type === 'number' ? Number(s) : s;
  }
  return p;
}

function validateField(f: FieldDef, values: FormValues): string | undefined {
  const v = (values[f.name] ?? '').trim();
  if (f.required && !v) return `${f.label} is required`;
  if (!v) return undefined;
  if (f.type === 'number' && Number.isNaN(Number(v))) return 'Enter a number';
  if (f.type === 'email' && !/^\S+@\S+\.\S+$/.test(v)) return 'Enter a valid email';
  return f.validate?.(v, values);
}

interface Props<T extends { id: string; is_active: boolean }> {
  config: MasterConfig<T>;
  open: boolean;
  onClose: () => void;
  row?: T | null;
  initial?: Partial<FormValues>;
  onSaved: (row: T) => void;
}

/** Add / edit form for any master. Also used for "+ Add new" inside the LR form. */
export function MasterForm<T extends { id: string; is_active: boolean }>({ config, open, onClose, row, initial, onSaved }: Props<T>) {
  const [values, setValues] = useState<FormValues>({});
  const [labels, setLabels] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [warning, setWarning] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    const base = toFormValues(config.fields, row as Record<string, unknown> | null);
    if (!row) Object.assign(base, config.defaults, initial);
    setValues(base);
    setLabels(row && config.displayLabels ? config.displayLabels(row) : {});
    setErrors({});
    setWarning(null);
  }, [open, row]); // eslint-disable-line react-hooks/exhaustive-deps

  const sections = useMemo(() => {
    const m = new Map<string, FieldDef[]>();
    for (const f of config.fields) m.set(f.section, [...(m.get(f.section) ?? []), f]);
    return [...m.entries()];
  }, [config.fields]);

  function set(name: string, value: string) {
    setValues((prev) => {
      const next = { ...prev, [name]: value };
      return config.derive ? ({ ...next, ...config.derive(name, next) } as FormValues) : next;
    });
    setErrors((e) => ({ ...e, [name]: '' }));
    setWarning(null);
  }

  async function save(force = false) {
    const errs: Record<string, string> = {};
    for (const f of config.fields) {
      const e = validateField(f, values);
      if (e) errs[f.name] = e;
    }
    setErrors(errs);
    if (Object.keys(errs).length) { toast.error('Please correct the highlighted fields'); return; }
    setSaving(true);
    try {
      if (!force && config.duplicateCheck) {
        const w = await config.duplicateCheck(values, row?.id);
        if (w) { setWarning(w); return; }
      }
      const payload = toPayload(config.fields, values);
      const saved = row
        ? await put<T>(`/m/${config.resource}/${row.id}`, payload)
        : await post<T>(`/m/${config.resource}`, payload);
      toast.success(`${config.singular} ${row ? 'updated' : 'saved'}`);
      onSaved(saved);
      onClose();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setSaving(false);
    }
  }

  function renderInput(f: FieldDef) {
    const v = values[f.name] ?? '';
    const invalid = !!errors[f.name];
    switch (f.type) {
      case 'textarea':
        return <Textarea value={v} invalid={invalid} placeholder={f.placeholder} onChange={(e) => set(f.name, e.target.value)} />;
      case 'select':
        return (
          <Select value={v} invalid={invalid} onChange={(e) => set(f.name, e.target.value)}>
            {!f.required && <option value="">—</option>}
            {f.options?.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </Select>
        );
      case 'state':
        return (
          <Select value={v} invalid={invalid} onChange={(e) => set(f.name, e.target.value)}>
            <option value="">— Select state —</option>
            {STATES.map((s) => <option key={s.code} value={s.name}>{s.code} · {s.name}</option>)}
          </Select>
        );
      case 'vehicle':
        return (
          <Combobox
            value={labels[f.name] ?? ''}
            placeholder="Search vehicle number"
            onTextChange={(t) => setLabels((l) => ({ ...l, [f.name]: t }))}
            onSelect={(o) => {
              set(f.name, o?.id ?? '');
              if (o) setLabels((l) => ({ ...l, [f.name]: o.label }));
            }}
            search={async (q) => {
              const r = await get<{ rows: { id: string; vehicle_number: string; vehicle_type: string | null }[] }>('/m/vehicles', { q, pageSize: 15 });
              return r.rows.map((d) => ({ id: d.id, label: formatVehicleNo(d.vehicle_number), sublabel: d.vehicle_type ?? undefined, data: d }));
            }}
          />
        );
      default:
        return (
          <Input
            type={f.type === 'number' ? 'text' : f.type === 'tel' ? 'tel' : f.type}
            inputMode={f.type === 'number' ? 'decimal' : f.type === 'tel' ? 'numeric' : undefined}
            value={v}
            invalid={invalid}
            placeholder={f.placeholder}
            className={f.upper ? 'uppercase' : undefined}
            onChange={(e) => set(f.name, e.target.value)}
          />
        );
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="xl"
      title={row ? `Edit ${config.singular}` : `Add ${config.singular}`}
      footer={warning ? (
        <>
          <Button variant="outline" onClick={() => setWarning(null)}>Go back</Button>
          <Button variant="danger" loading={saving} onClick={() => save(true)}>Save anyway</Button>
        </>
      ) : (
        <>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button loading={saving} onClick={() => save()}>{row ? 'Update' : 'Save'} {config.singular}</Button>
        </>
      )}
    >
      <form onSubmit={(e) => { e.preventDefault(); save(); }} className="space-y-6">
        {warning && (
          <div className="flex gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> <span>{warning}</span>
          </div>
        )}
        {sections.map(([section, fields]) => (
          <fieldset key={section}>
            <legend className="mb-3 text-sm font-semibold text-navy-800">{section}</legend>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              {fields.map((f) => (
                <Field key={f.name} label={f.label} required={f.required} error={errors[f.name]} hint={f.hint}
                  className={f.wide ? 'sm:col-span-2' : undefined}>
                  {renderInput(f)}
                </Field>
              ))}
            </div>
          </fieldset>
        ))}
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}
