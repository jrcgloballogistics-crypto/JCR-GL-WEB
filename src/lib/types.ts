export type AppRole = 'admin' | 'operations' | 'accounts' | 'viewer';
export type WeightUnit = 'KG' | 'MT';

export interface Profile {
  id: string;
  full_name: string;
  email: string | null;
  role: AppRole;
  is_active: boolean;
  created_at: string;
}

export interface CompanySettings {
  id: number;
  company_name: string;
  header_blessing: string | null;
  address_line1: string | null;
  address_line2: string | null;
  city: string | null;
  tehsil: string | null;
  district: string | null;
  state: string | null;
  state_code: string | null;
  pin_code: string | null;
  gstin: string | null;
  pan: string | null;
  phones: string | null;
  email: string | null;
  website: string | null;
  logo_path: string | null;
  signature_path: string | null;
  bank_name: string | null;
  bank_account_no: string | null;
  bank_ifsc: string | null;
  bank_branch: string | null;
  bank_account_holder: string | null;
  bank_upi_id: string | null;
  authorised_signatory: string | null;
  invoice_declaration: string | null;
  detention_free_hours: number | string;
  detention_grace_hours: number | string;
  detention_min_hours: number | string;
  detention_basis: 'hour' | 'day';
  detention_rate_per_hour: number | string;
  detention_rate_per_day: number | string;
  lr_title: string;
  lr_caution_text: string | null;
  lr_terms: string | null;
  lr_declaration: string | null;
  invoice_terms: string | null;
  default_pickup_type: string | null;
  default_delivery_type: string | null;
  default_payment_status: string | null;
  default_weight_unit: WeightUnit;
  default_sac_code: string | null;
  cgst_rate: number;
  sgst_rate: number;
  igst_rate: number;
  operations_can_edit_freight: boolean;
  pdf_settings: { lr_orientation?: 'landscape' | 'portrait'; lr_copies?: string[]; show_logo?: boolean };
  logo_file_id: string | null;
  signature_file_id: string | null;
  invoice_title: string;
  payment_terms: string | null;
  invoice_due_days: number;
  fy_start_month: number;
  date_format: string;
  currency: string;
  doc_max_mb: number;
  doc_allowed_types: string;
  alert_expiry_days: number;
  draft_alert_days: number;
  updated_at: string;
}

export interface Vendor {
  id: string;
  name: string;
  vendor_type: string | null;
  gstin: string | null;
  pan: string | null;
  state: string | null;
  mobile: string | null;
  contact_person: string | null;
  email: string | null;
  address: string | null;
  bank_details: string | null;
  notes: string | null;
  opening_balance: string | number;
  opening_balance_date: string | null;
  is_active: boolean;
}

export interface ExpenseCategory { id: string; name: string; applies_to: 'any' | 'vehicle' | 'trip' | 'office'; is_active: boolean }

export interface DocumentSequence {
  id: string;
  doc_type: 'lr' | 'invoice' | 'trip' | 'payment';
  mode: 'manual' | 'auto';
  prefix: string;
  suffix: string;
  next_number: number;
  padding: number;
}

export interface Party {
  id: string;
  party_code: number;
  name: string;
  party_type: 'consignor' | 'consignee' | 'both';
  gstin: string | null;
  pan: string | null;
  address: string | null;
  city: string | null;
  district: string | null;
  state: string | null;
  state_code: string | null;
  pin_code: string | null;
  contact_person: string | null;
  mobile: string | null;
  alt_mobile: string | null;
  email: string | null;
  billing_address: string | null;
  notes: string | null;
  opening_balance: string | number;
  opening_balance_date: string | null;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface PartyAddress {
  id: string;
  party_id: string;
  label: string;
  address: string;
  city: string | null;
  district: string | null;
  state: string | null;
  state_code: string | null;
  pin_code: string | null;
  gstin: string | null;
  contact_person: string | null;
  mobile: string | null;
  is_default: boolean;
}

export interface Vehicle {
  id: string;
  vehicle_code: number;
  vehicle_number: string;
  vehicle_type: string | null;
  capacity: number | null;
  capacity_unit: WeightUnit;
  category: 'own' | 'attached' | 'market';
  owner_name: string | null;
  owner_mobile: string | null;
  rc_number: string | null;
  rc_expiry: string | null;
  insurance_company: string | null;
  insurance_policy_no: string | null;
  insurance_expiry: string | null;
  fitness_expiry: string | null;
  permit_number: string | null;
  permit_expiry: string | null;
  puc_number: string | null;
  puc_expiry: string | null;
  notes: string | null;
  is_active: boolean;
}

export interface Driver {
  id: string;
  driver_code: number;
  name: string;
  mobile: string | null;
  alt_mobile: string | null;
  licence_number: string | null;
  licence_expiry: string | null;
  address: string | null;
  assigned_vehicle_id: string | null;
  emergency_contact_name: string | null;
  emergency_contact_number: string | null;
  notes: string | null;
  is_active: boolean;
  assigned_vehicle?: { vehicle_number: string } | null;
}

export interface Material {
  id: string;
  name: string;
  description: string | null;
  hsn_code: string | null;
  default_packing: string | null;
  default_unit: string | null;
  notes: string | null;
  is_active: boolean;
}

export interface Destination {
  id: string;
  name: string;
  address: string | null;
  district: string | null;
  state: string | null;
  state_code: string | null;
  pin_code: string | null;
  default_distance_km: number | null;
  default_transit_days: number | null;
  is_active: boolean;
}
