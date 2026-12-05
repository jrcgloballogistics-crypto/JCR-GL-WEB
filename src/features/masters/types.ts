import type { ReactNode } from 'react';
import type { Permission } from '@/lib/auth';
import type { XCol } from '@/lib/excel';

export type FieldType = 'text' | 'textarea' | 'number' | 'select' | 'date' | 'email' | 'tel' | 'state' | 'vehicle';

export type FormValues = Record<string, string>;

export interface FieldDef {
  name: string;
  label: string;
  type: FieldType;
  required?: boolean;
  options?: { value: string; label: string }[];
  placeholder?: string;
  section: string;
  wide?: boolean;
  upper?: boolean;
  hint?: string;
  /** return an error message, or undefined when valid */
  validate?: (value: string, values: FormValues) => string | undefined;
}

export interface ColumnDef<T> {
  key: string;
  label: string;
  render?: (row: T) => ReactNode;
  className?: string;
}

export interface MasterConfig<T extends { id: string; is_active: boolean }> {
  /** API resource: /api/m/<resource> */
  resource: string;
  /** audit-log table name for the history panel */
  historyTable: string;
  title: string;
  singular: string;
  subtitle: string;
  icon: ReactNode;
  searchPlaceholder: string;
  fields: FieldDef[];
  defaults?: Partial<FormValues>;
  columns: ColumnDef<T>[];
  /** Excel export columns */
  exportColumns: XCol[];
  writePermission: Permission;
  rowTitle: (row: T) => string;
  rowSubtitle?: (row: T) => ReactNode;
  derive?: (changed: string, values: FormValues) => Partial<FormValues>;
  displayLabels?: (row: T) => Record<string, string>;
  detail?: (row: T, canWrite: boolean) => ReactNode;
  /** documents panel link column, e.g. vehicle_id */
  documentLink?: string;
  duplicateCheck?: (values: FormValues, editingId?: string) => Promise<string | null>;
}
