# Application architecture

```
Browser (React + TS, Tailwind)        SSCR server (Node, Hono)                 PostgreSQL
┌───────────────────────────┐  /api   ┌──────────────────────────────┐  SQL   ┌──────────────────────────────┐
│ pages / features          │───────▶ │ access gate (header + key)    │──────▶ │ tables + constraints          │
│ TanStack Query cache      │  JSON   │ routes: masters, LR, billing, │        │ triggers: stamp, audit,       │
│ src/lib/api.ts            │ ◀────── │  payments, ledger, trips,     │        │  normalise, billing rules     │
│ PDFs built in browser     │         │  reports, import, backup …    │        │ numbering, unique GR no.      │
│ (shared/pdf.ts, pdfmake)  │         │ migrations on start           │        │ RLS: Supabase public API has  │
└───────────────────────────┘         └──────────────────────────────┘        │  no access to business tables │
                                       npm start (PC) or api/ on Vercel         └──────────────────────────────┘
                                                                                 Supabase, or PGlite offline/tests
```

## Security model

Single owner login. The browser never talks to the database and holds no database key.

- **Owner login** (`server/auth.ts`): the only credentials are the server environment variables
  `OWNER_EMAIL`, `OWNER_PASSWORD`, `APP_SESSION_SECRET` (never stored in the database, never sent
  to the browser). Email and password are compared in constant time. The server / Vercel function
  refuses to run without all three.
- **Sessions:** `POST /api/auth/login` sets an HttpOnly, SameSite=Lax cookie (`__Host-` prefix and
  `Secure` over HTTPS) holding `<random id>.<expiry>.<HMAC signature>`. The signing key is derived
  from all three variables, so changing any of them logs every device out. Only a SHA-256 hash of
  the session id is kept server-side (`auth_sessions`), so `POST /api/auth/logout` really ends the
  session. `GET /api/auth/me` reports whether the browser is logged in.
- **Every API route** except `/api/health` and `/api/auth/{login,logout,me}` answers 401 without a
  valid, unexpired, not-logged-out session. That includes file / document / backup downloads.
- **Pages:** without a valid session every page except `/login` redirects to `/login` on the
  server (`pageGate` in `server/auth.ts` for `npm start`; `middleware.ts` on Vercel), and React's
  `<RequireAuth>` does the same in the browser.
- **Rate limit:** 5 failed logins per address and 50 in total per 15 minutes (kept in the
  database, so it holds across restarts and serverless instances).
- **This computer only** (default, `HOST=127.0.0.1`): the server also accepts only requests whose
  Host is localhost (blocks DNS rebinding).
- **CSRF:** every API call must carry `x-sscr-client: 1`. Browsers cannot send a custom header cross-site
  without a CORS pre-flight, which the server never grants, so other websites can't call the API.
  Cross-site `Sec-Fetch-Site` and foreign `Origin` headers on writes are refused too.
- Body size limits, `nosniff`, `X-Frame-Options: DENY`, `no-referrer`. Uploaded documents are
  checked by content (a renamed .exe is not accepted as a PDF).
- Business rules live in the database (unique GR numbers, LR billed once, cancelled/final LR
  locks, invoices with payments can't be cancelled, audit log), so they hold regardless of the screens.

## Folder layout

```
server/
  index.ts         npm start: loads .env, migrates, serves dist/ + API
  app.ts           login routes, auth + CSRF middleware, security headers, route mounting
  auth.ts          owner login: settings, signed sessions, logout, rate limit, page redirect
  db.ts            one Db interface over postgres.js (Supabase) and PGlite (tests / offline)
  migrate.ts       applies supabase/migrations/*.sql in order, records them
  routes/          masters, lrs, finance (invoices, notes, payments), operations (trips,
                   expenses, vendor payments, ledger), insights (dashboard, reports, search,
                   alerts), files (documents), importer (Excel), backup, settings
api/index.ts       the same app as a Vercel Function (see docs/DEPLOY.md)
middleware.ts      Vercel: redirects pages to /login without a valid session cookie
shared/            used by browser and server: india.ts (GST states, GSTIN/vehicle cleaning),
                   money.ts (GST, round-off, amount in words), format.ts, pdf.ts (LR, invoice,
                   receipt, notes, ledger, report PDFs)
src/
  lib/api.ts       fetch wrapper, friendly errors, 401 → back to login
  lib/auth.tsx     AuthProvider (session check on load), RequireAuth, logout
  components/      AppLayout, GlobalSearch, HistoryPanel, pickers, common UI
  features/        masters (config-driven), parties, vehicles, drivers, materials,
                   lr, billing, payments, operations, documents
  pages/           Login, Dashboard, Reports, Alerts, Documents, ImportExport, Backup, Settings
supabase/migrations/  SQL schema (source of truth); setup_all.sql is a generated bundle
tests/             auth (login, sessions, every route/page closed), api.e2e (workflow + security),
                   vercel, pdf, unit, ui.smoke / ui.layout (Edge via playwright-core)
```

## Status

| Area | Status |
|---|---|
| Schema, settings, dashboard, masters | ✅ |
| LR entry form, LR PDF (A4 landscape, copies, multi-page), register, duplicate, cancel | ✅ |
| Trips, expenses, vendor bills & payments | ✅ |
| GST invoices (multi-LR, CGST/SGST/IGST/RCM), credit/debit notes, receipts, party ledger | ✅ |
| Reports (incl. P&L), alerts, global search, documents, Excel import/export, backup/restore | ✅ |
| Automated tests: 37 API/PDF/unit + 17-step real-browser workflow (desktop + phone) | ✅ passing |
| Go-live: Supabase project, real data import, deployment | waiting on owner |
