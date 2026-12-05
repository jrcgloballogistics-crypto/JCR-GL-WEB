import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import clsx from 'clsx';
import { Plus, Search } from 'lucide-react';
import { Spinner } from './ui';

export interface ComboOption<T = unknown> {
  id: string;
  label: string;
  sublabel?: string;
  data: T;
}

interface Props<T> {
  /** Text shown in the box (selected label or free text) */
  value: string;
  onTextChange?: (text: string) => void;
  onSelect: (opt: ComboOption<T> | null) => void;
  search: (q: string) => Promise<ComboOption<T>[]>;
  placeholder?: string;
  /** Shows "+ Add “text”" when no exact match */
  onCreate?: (text: string) => void;
  createLabel?: string;
  allowFreeText?: boolean;
  invalid?: boolean;
  disabled?: boolean;
  renderOption?: (o: ComboOption<T>) => ReactNode;
}

/**
 * Database-backed autocomplete. Types to search, arrow keys + Enter to pick,
 * optional inline "Add new" action, optional free-text entry
 * (vehicle numbers can be typed even if not yet in Vehicle Master).
 */
export function Combobox<T>({
  value, onTextChange, onSelect, search, placeholder, onCreate, createLabel = 'Add new',
  allowFreeText, invalid, disabled, renderOption,
}: Props<T>) {
  const [open, setOpen] = useState(false);
  const [options, setOptions] = useState<ComboOption<T>[]>([]);
  const [loading, setLoading] = useState(false);
  const [active, setActive] = useState(0);
  const listId = useId();
  const wrap = useRef<HTMLDivElement>(null);
  const reqId = useRef(0);

  useEffect(() => {
    if (!open) return;
    const id = ++reqId.current;
    setLoading(true);
    const t = setTimeout(async () => {
      try {
        const res = await search(value.trim());
        if (id === reqId.current) { setOptions(res); setActive(0); }
      } finally {
        if (id === reqId.current) setLoading(false);
      }
    }, 200);
    return () => clearTimeout(t);
  }, [value, open]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const h = (e: MouseEvent) => { if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, []);

  const exact = options.some((o) => o.label.toLowerCase() === value.trim().toLowerCase());
  const showCreate = !!onCreate && value.trim().length > 0 && !exact;
  const total = options.length + (showCreate ? 1 : 0);

  function choose(i: number) {
    if (i < options.length) { onSelect(options[i]); setOpen(false); }
    else if (showCreate) { onCreate!(value.trim()); setOpen(false); }
  }

  return (
    <div ref={wrap} className="relative">
      <div className="relative">
        <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
        <input
          className={clsx('input pl-8', invalid && 'input-error')}
          value={value}
          disabled={disabled}
          placeholder={placeholder}
          role="combobox"
          aria-expanded={open}
          aria-controls={listId}
          autoComplete="off"
          onFocus={() => setOpen(true)}
          onChange={(e) => {
            onTextChange?.(e.target.value);
            if (!allowFreeText) onSelect(null);
            setOpen(true);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setActive((a) => Math.min(a + 1, total - 1)); }
            else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
            else if (e.key === 'Enter' && open && total > 0) { e.preventDefault(); choose(active); }
            else if (e.key === 'Escape' || e.key === 'Tab') setOpen(false);
          }}
        />
        {loading && <Spinner className="absolute right-2.5 top-1/2 h-4 w-4 -translate-y-1/2" />}
      </div>
      {open && (total > 0 || (!loading && value.trim())) && (
        <ul id={listId} role="listbox" className="absolute z-30 mt-1 max-h-72 w-full overflow-auto rounded-lg border border-slate-200 bg-white py-1 shadow-lg">
          {options.map((o, i) => (
            <li
              key={o.id}
              role="option"
              aria-selected={i === active}
              onMouseDown={(e) => { e.preventDefault(); choose(i); }}
              onMouseEnter={() => setActive(i)}
              className={clsx('cursor-pointer px-3 py-2 text-sm', i === active ? 'bg-navy-50' : 'hover:bg-slate-50')}
            >
              {renderOption ? renderOption(o) : (
                <>
                  <div className="font-medium text-slate-800">{o.label}</div>
                  {o.sublabel && <div className="truncate text-xs text-slate-500">{o.sublabel}</div>}
                </>
              )}
            </li>
          ))}
          {showCreate && (
            <li
              role="option"
              aria-selected={active === options.length}
              onMouseDown={(e) => { e.preventDefault(); choose(options.length); }}
              onMouseEnter={() => setActive(options.length)}
              className={clsx('flex cursor-pointer items-center gap-2 border-t border-slate-100 px-3 py-2 text-sm font-medium text-navy-700',
                active === options.length ? 'bg-navy-50' : 'hover:bg-slate-50')}
            >
              <Plus className="h-4 w-4" /> {createLabel} “{value.trim()}”
            </li>
          )}
          {!loading && options.length === 0 && !showCreate && (
            <li className="px-3 py-2 text-sm text-slate-500">No matches</li>
          )}
        </ul>
      )}
    </div>
  );
}
