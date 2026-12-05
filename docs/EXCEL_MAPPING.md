# Excel → website field mapping

Source inspected: `SHREE SAWARIYA LR.xlsm` (Desktop, 13-11-2026), read-only copy.
Also referenced: issued tax invoice `INVOICE SSCR\383.pdf` for the invoice layout.

## Workbook structure found

| Sheet | Purpose | Notes |
|---|---|---|
| **Sheet1** | The printed LR / bilty | A4 **landscape**, print area `B1:P31`. Two macro buttons: **NEW LR** and **Printout**. |
| **Sheet2** | Party list + vehicle list | Col B = vehicle numbers (15). Cols C–F = parties (15 rows). The vehicle and party on the same row are **unrelated**. |
| Sheet3 | Empty | — |

Formulas in Sheet1: `D8 = TODAY()`; consignor/consignee address & GSTIN are
`VLOOKUP(name, Sheet2!C3:K16, 2/3/4, 0)` → the website's party auto-fill replaces these.

## Sheet1 (LR) → `lrs` table

| Excel cell | Excel label / sample value | Website field | Notes |
|---|---|---|---|
| B3 | Shree sanwariya Construction & Roadlines | `company_settings.company_name` | Editable in Settings; copied into each LR's `company_snapshot` |
| B4 | Surajbari Mata Tempal … Contact No. 7627081211, 8890616320 | `company_settings.address_*`, `phones` | |
| D6 | GST NO: 08CGYPJ6030P1ZJ | `company_settings.gstin` | |
| H6 | NON NEGOTIABLE WAY BILL | `company_settings.lr_title` | Now "CONSIGNMENT NOTE / NON NEGOTIABLE WAY BILL" (editable) |
| F8 | GOODS ARE CARRIED AT OWNER'S RISK ONLY | `company_settings.lr_caution_text` | |
| D8 | Date (`=TODAY()`) | `lrs.lr_date` | Defaults to today (IST), **editable**. Excel's TODAY() changed the date every time the file was opened; the website stores the real date. |
| D9 | GR No: 435 | `lrs.lr_number` | Manual, **unique**. Optional auto-numbering continues from **436** |
| E9 | Vehicle No: | `lrs.vehicle_number` (+ `vehicle_id`) | Typed freely, with suggestions from Vehicle Master |
| L8 | E-WAY BILL: 134566 | `lrs.eway_bill_no` | Manual only; never generated |
| J9 | Type of pick up: Door to Door | `lrs.pickup_type` | Default from Settings |
| J10 | Type of delivery: Door to Door | `lrs.delivery_type` | Default from Settings |
| C11 | Insurance Policy No: | `lrs.insurance_policy_no` | |
| J11 | Payment Status: To Be Billed | `lrs.payment_status` | To Be Billed / Paid / Unpaid / Partially Paid / To Pay |
| C14 | CONSIGNOR: Sirhind Steels | `lrs.consignor_id` + `consignor_name` | Picked from Party Master; name copied as snapshot |
| C15–C16 | (VLOOKUP address lines) | `lrs.consignor_address` | Editable per LR without changing the master |
| C17 | GSTIN/UIN : 27BNLPK2192N1ZE | `lrs.consignor_gstin`, `consignor_state`, `consignor_state_code` | State derived from GSTIN |
| H14–H17 | COSNIGNEE: ArcelorMittal … | `lrs.consignee_*` | Same as consignor |
| C18/C19 | NO.OF PKG: 1 | `lr_materials.packages` | One row per material (unlimited rows) |
| D18/D19 | METHOD OF PACKING | `lr_materials.packing_method` | |
| H18/H19 | Charged weight: 1261 KGS | `lrs.charged_weight` = 1261, `charged_weight_unit` = KG | Number and unit stored separately |
| J18/J19 | Service Tax will be paid by: Consignor | `lrs.gst_paid_by` | |
| L18/L19 | Octroi will be paid by: Consignor | `lrs.octroi_paid_by` | |
| C20/C21 | Invoice number: L600583 | `lrs.invoice_no` and/or `lr_materials.invoice_no` | Manual only |
| K20/K21 | VALUE: 8530959 | `lr_materials.goods_value` | ₹ |
| C24–C25 | "Received above shipment … octroi & Taxes as applicable" | `company_settings.lr_declaration` | |
| K24/K25 | AMOUNT CHARGES: To Be Billed | `lrs.amount_charges_text` / `freight_amount` | Shows the amount if entered, otherwise the text |
| K27 | Booked By: | `lrs.booked_by` | |
| C29 | Name/Sign./Rubber Stamp of consignee | `lr_signatures` (role = consignee) | Upload or touch-signature |
| K29/L29 | Name: / Signature | `lr_signatures` (role = transporter) | Defaults to company signature/stamp from Settings |
| Button | NEW LR (macro) | **Save & New LR** button | |
| Button | Printout (macro) | **Print / Download PDF** | Generated from saved data |

### New fields not in the Excel (from your requirements list)

C.N. number, distance (km), transit days, load type, net / gross / min-guarantee /
actual loading / actual unloading weight (each with KG/MT), E-way bill date & validity,
invoice date, extra documents, freight / rate per MT / advance / balance / payment mode /
freight paid by, transit-insurance details, GST/GTA applicability, detention
(reporting / releasing time, reason), remarks, driver details, signatures for all four parties.

## Sheet2 → masters

| Excel column | Website |
|---|---|
| B "Vehicle No:" | `vehicles.vehicle_number` (stored as `RJ30GA3002`, shown as `RJ 30 GA 3002`) |
| C "CONSIGNOR:" | `parties.name` (type = **both**: the same list fed consignor and consignee) |
| D + E (address lines) | `parties.address` (+ city / district / PIN split where possible) |
| F "GSTIN/UIN: …" | `parties.gstin`. Text like "GSTIN/UIN :" / "GSTIN NO:" is stripped automatically. State code & PAN derived. |

### Data issues found in Sheet2 (please confirm before import)

1. **Welspun Corp Limited – Steel Division** appears twice (rows 15 and 17). It will be imported once.
2. **Shyam Sel & Power Limited** (address: Pithampur, Dhar, **Madhya Pradesh**) has GSTIN
   `08ABBCS6927M1ZS`, which is a **Rajasthan** GSTIN and the same as **N4 Dariba Warehouse**. One of the two is probably a copy-paste error.
3. **PCA Processing Unit India** appears with two GSTINs (Rajasthan `08AAMCP1298G1Z1`, Maharashtra `27AAMCP1298G1Z1`).
   Suggest: one party with the Thane unit as an *additional address*, or two parties. Your choice.
4. **Sandvik (Kayad Mine)** and **Vaibhav Power Solutions LLP** have no GSTIN.
5. Some names have a stray prefix such as "03:" (`03:KAYAD MINE UDAIPUR SANDVIK…`).

These will be shown as warnings in the import preview (Phase 6). Nothing is imported automatically.

## Invoice no. 383 (PDF) → `invoices` / `invoice_lrs`

| Invoice element | Website field |
|---|---|
| Header blessing line, company name, address, GSTIN, contacts | `company_settings` (snapshot saved on each invoice) |
| Vendor Code | `invoices.vendor_code` |
| State Code 08 | `invoices.party_state_code` |
| DATE / INVOICE NO. 383 | `invoice_date` / `invoice_number` (manual or auto, continues from 384) |
| Bill To: Name, Address, GSTIN | `party_id` + `party_name/address/gstin` snapshot |
| Rows: FROM, TO, Description & Date, HSN/SAC, AMOUNT | `invoice_lrs.from_station, to_station, description, hsn_sac (9965), amount` |
| Total Amount / SGST 9% / CGST 9% / IGST 0% / Grand Total | `taxable_value`, `sgst_*`, `cgst_*`, `igst_*`, `grand_total` |
| Rupees … Only | `amount_in_words` (auto) |
| Bank details (Bank of Baroda Railmagra, A/C, IFSC) | `company_settings.bank_*` |
| Terms & Conditions (3 lines) | `company_settings.invoice_terms` |
| "Sing…" | signature/stamp image from Settings |

A line can be linked to an LR (prevents double billing) **or** be a free line like "MATERIAL SIFT",
which has no LR, as on invoice 383.

## SSCR BILL BOOK

The shortcut points to `D:\SSCR BILL BOOK.xlsm`. That file is **password-protected (encrypted)**,
so its sheets could not be read. Provide the password, or save an unprotected copy, and it will be mapped here.
