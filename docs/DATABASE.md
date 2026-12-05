# Database design (PostgreSQL)

Source of truth: `supabase/migrations/*.sql`, applied in order by `server/migrate.ts`. Verified by `npm test` (runs the full schema on an in-memory PGlite database).

## Conventions

- Every table: `id uuid` primary key, `created_at`, `updated_at`, `created_by`, `updated_by`.
  These are filled by the `tg_stamp` trigger, never by the app (owner mode: there are no user accounts, so the user columns stay empty).
- Every business table has an **audit trigger** → `audit_logs` (old row, new row, changed fields, user, time).
- **Row Level Security** is on and *forced* for every table.
- Money: `numeric(14,2)`. Weights: `numeric(14,3)` + a separate `KG/MT` unit column per weight.
- Dates are Indian dates (`Asia/Kolkata`).

## Entity relationships

```mermaid
erDiagram
  profiles ||--o{ audit_logs : "changed_by"
  parties ||--o{ party_addresses : has
  parties ||--o{ lrs : "consignor / consignee / billing party"
  vehicles ||--o{ lrs : "vehicle_id (optional)"
  vehicles ||--o{ drivers : "assigned vehicle"
  drivers ||--o{ lrs : "driver (optional)"
  trips ||--o{ lrs : groups
  lrs ||--o{ lr_materials : "material rows"
  lrs ||--o{ lr_documents : "extra documents"
  lrs ||--o{ lr_signatures : "4 signatures"
  materials ||--o{ lr_materials : "optional link"
  invoices ||--o{ invoice_lrs : lines
  lrs ||--o| invoice_lrs : "billed once (active)"
  invoices ||--o{ payments : receives
  parties ||--o{ invoices : billed
  vehicles ||--o{ expenses : ""
```

## Tables

| Table | Purpose | Key rules |
|---|---|---|
| `profiles` | One row per login: name, **role** (admin / operations / accounts / viewer), active flag | First signup = active admin; later signups inactive until approved; cannot remove the last admin |
| `company_settings` | Single row: name, address, GSTIN, logo, signature, bank, GST rates, LR/invoice text, defaults, PDF layout | Starts with NO company details (blank name); the owner fills them in Settings. Only generic document defaults are seeded |
| `document_sequences` | LR / invoice / trip / receipt numbering: manual or auto, prefix, suffix, next number, padding | `take_document_number()` locks the row → no duplicate numbers with 2 users at once. LR and invoice start at 1; set the starting numbers in Settings → Numbering |
| `parties` | Consignors / consignees / billing parties. `party_type` = consignor / consignee / **both** | GSTIN format checked; GSTIN upper-cased, state code + PAN derived; fuzzy name search index |
| `party_addresses` | Extra addresses / branch GSTINs per party | Max one default per party |
| `vehicles` | Vehicle master incl. RC / insurance / fitness / permit dates | Number normalised to `RJ27GB7723`, unique |
| `drivers` | Driver master, optional assigned vehicle | Licence number unique if given |
| `vendors` | Fleet owners, brokers, fuel pumps, workshops | |
| `destinations` | Stations with default distance / transit days | Unique name |
| `materials` | Material descriptions + HSN, default packing & unit | Unique name |
| `trips` | Groups LRs on one vehicle movement, hire amount | |
| `lrs` | **The LR / bilty.** All sections A–I. Stores a **snapshot** of consignor, consignee, vehicle, driver and company details | GR number unique (case/space-insensitive); vehicle auto-linked to master; cancel needs a reason and locks the LR; freight fields can be locked for Operations |
| `lr_materials` | Unlimited material rows per LR | |
| `lr_documents` | Additional documents (invoice, e-way bill, challan, scans) | |
| `lr_signatures` | Consignor / consignee / driver / transporter signature + name | One per role per LR |
| `invoices` | Tax invoice with party snapshot, tax type (intra / inter / RCM / exempt), CGST/SGST/IGST, total, words | Number unique; cancelling releases its LRs; a cancelled invoice cannot be re-opened |
| `invoice_lrs` | Invoice lines, linked to an LR or free text | **An LR can be on only one active invoice** (partial unique index); cancelled LRs can't be billed |
| `payments` | Receipts against invoices / parties incl. TDS | `invoices.amount_paid` kept in sync automatically |
| `expenses` | Diesel, toll, repairs, driver advance… per vehicle / trip / LR | |
| `audit_logs` | Full change history | Admin-read only; written only by triggers |
| `auth_sessions` | Owner login sessions: SHA-256 hash of the random session id + expiry (migration 009) | Lets logout end a session for real. No email / password stored (those are env variables). Not in backups |
| `auth_login_failures` | Failed login attempts per client address (migration 009) | Login rate limit across restarts / serverless instances; rows older than 15 min are deleted. Not in backups |

## Why snapshots

`lrs.consignor_name/address/gstin…`, `invoices.party_*`, and `company_snapshot` hold the values
**as printed**. Editing a party, vehicle or the company address later never changes an
old LR or invoice, so any old PDF can be regenerated exactly. The `*_id` columns still link to the
master for search and party history.

## Who can do what (enforced in the database, not only the screen)

| | Admin | Operations | Accounts | Viewer |
|---|:-:|:-:|:-:|:-:|
| Read masters & LRs | ✓ | ✓ | ✓ | ✓ |
| Add/edit parties | ✓ | ✓ | ✓ | – |
| Add/edit vehicles, drivers, materials, stations | ✓ | ✓ | – | – |
| Create/edit LRs | ✓ | ✓ | ✓ (payment status) | – |
| Freight amounts on LR | ✓ | setting | ✓ | – |
| Invoices, payments, expenses (read & write) | ✓ | – | ✓ | – |
| Settings, numbering, users | ✓ | – | – | – |
| Delete any record permanently | ✓ | – | – | – |
| Audit log | ✓ | – | – | – |

## Server functions (RPC)

| Function | Used for |
|---|---|
| `peek_document_number(type)` / `take_document_number(type)` | Show / reserve next LR or invoice number |
| `dashboard_stats(from, to)` | All dashboard figures; finance figures only for admin/accounts |
| `recent_activity(limit)` | Activity feed (finance entries hidden from non-finance roles) |
| `party_history(party_id)` | LR counts + change log for a party |
| `lr_billing_info(lr_ids[])`, `billed_lr_ids()` | Whether / where an LR is billed (no amounts revealed) |

## Storage buckets

| Bucket | Public | Contents |
|---|---|---|
| `branding` | yes (read) | Logo, company stamp/signature (needed on PDFs). Admin uploads only |
| `signatures` | no | LR signatures |
| `lr-files` | no | Scanned documents attached to LRs |
| `imports` | no | Uploaded Excel files for import (admin) |
