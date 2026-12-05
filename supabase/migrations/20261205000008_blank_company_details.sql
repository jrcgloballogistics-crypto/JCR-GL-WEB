-- =====================================================================
-- 008: company details are entered by the owner in Settings, not pre-filled.
--   Older versions of migration 1 seeded one specific company's name, address, GSTIN,
--   phones and bank account. This clears those seeded values on databases set up
--   earlier. A field is cleared ONLY if it still holds the exact seeded value, so
--   anything already typed in Settings is kept. LRs / invoices already issued keep
--   their own company snapshot and are not touched.
-- =====================================================================

update public.company_settings set
  company_name    = coalesce(nullif(company_name, 'SHREE SANWARIYA CONSTRUCTION & ROADLINES'), ''),
  header_blessing = nullif(header_blessing, '" Om Jai Shree Sanwariya Seth "    " Shree Ganeshaya Namah "    " Shree Khajuriya Shyam "'),
  address_line1   = nullif(address_line1, 'Surajbari Mata Ji Temple, Rajpura Dariba'),
  city            = nullif(city, 'Rajpura Dariba'),
  tehsil          = nullif(tehsil, 'Railmagra'),
  district        = nullif(district, 'Rajsamand'),
  -- state / state code are generic on their own: clear them only with the seeded GSTIN
  state           = case when gstin = '08CGYPJ6030P1ZJ' and state = 'Rajasthan' then null else state end,
  state_code      = case when gstin = '08CGYPJ6030P1ZJ' and state_code = '08' then null else state_code end,
  pin_code        = nullif(pin_code, '313211'),
  gstin           = nullif(gstin, '08CGYPJ6030P1ZJ'),
  pan             = nullif(pan, 'CGYPJ6030P'),
  phones          = nullif(phones, '7627081211, 8890616320'),
  bank_name       = case when bank_account_no = '44860200000684' and bank_name = 'Bank of Baroda' then null else bank_name end,
  bank_account_no = nullif(bank_account_no, '44860200000684'),
  bank_ifsc       = nullif(bank_ifsc, 'BARB0RAILMA'),
  bank_branch     = case when bank_account_no = '44860200000684' and bank_branch = 'Railmagra' then null else bank_branch end,
  invoice_terms   = nullif(invoice_terms, E'(1) Goods once sold will not be taken back or exchanged.\n(2) Interest @18% p.a. will be charged for payment after due date.\n(3) Subject to Railmagra jurisdiction only.')
where id = 1;

-- Starting numbers taken from that company's books (LR 436, invoice 384) go back to 1.
-- Numbering still continues after the highest number actually used, so nothing repeats.
update public.document_sequences set next_number = 1
 where (doc_type = 'lr' and next_number = 436) or (doc_type = 'invoice' and next_number = 384);
