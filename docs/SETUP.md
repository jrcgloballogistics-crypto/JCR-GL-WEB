# Setup guide: SSCR Transport Management System

You need this folder, Node.js (already installed), and, for real use, a free Supabase account.

## 1. Install

```powershell
npm install
npm run build
copy .env.example .env
```

## 1b. Set the owner login (required)

The app has one login: the owner's. The email and password are **not** stored in the database or
in the code. They are read from `.env` (on your PC) or from Vercel's Environment Variables (online).
Open `.env` and fill in:

```ini
OWNER_EMAIL=you@example.com
OWNER_PASSWORD=a long password you will remember
APP_SESSION_SECRET=<32+ random characters>
```

Generate the secret with:

```powershell
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
```

Rules: password 8+ characters (12+ recommended), secret 32+ characters and different from the
password. No spaces at the start or end of the values. The server refuses to start (and says
which one) if any of them is missing or too weak. Optional: `APP_SESSION_HOURS=12` = how long a
login lasts (1–720 hours).

**Changing the login:** edit the values in `.env` and restart the server (close it, run
`npm start` again). The old login stops working immediately and every device is logged out.
There is no "forgot password" screen: whoever can edit `.env` / Vercel sets the login.

`APP_ACCESS_KEY` from older versions is no longer used. Delete it from `.env`.

## 2a. Try it offline first (no account needed)

Leave `DATABASE_URL` unset (or `pglite:<folder>` outside OneDrive) and run:

```powershell
npm start
```

Open http://localhost:8080 and log in with `OWNER_EMAIL` / `OWNER_PASSWORD`. Data is saved in `%LOCALAPPDATA%\SSCR-TMS\data` on this PC (outside OneDrive, whose syncing can corrupt a live database).
Fine for trying things out; for daily business use the real database below.

## 2b. Real database (Supabase PostgreSQL)

1. https://supabase.com → **New project**. Name `sscr-tms`, region **South Asia (Mumbai)**,
   generate a strong database password and **save it somewhere safe**.
2. **Project Settings → Database → Connection string → URI**, *Transaction pooler* (port 6543).
   Put it in `.env` as `DATABASE_URL=...` with your password filled in.
3. Create the tables:
   ```powershell
   npm run db:migrate
   ```
   (`npm start` also applies any new migrations automatically.)
4. `npm start` → http://localhost:8080 → log in

The website talks only to this server; the server talks to the database. No Supabase key is
ever placed in the browser, and the Supabase public API has no access to business tables.

## 2c. Enter your company details (first start)

Nothing about the company is built in. Until a company name is saved, every page shows a
yellow **Set up your company first** notice. Open **Settings**:

- **Company:** name, address, state, PIN, GSTIN, PAN, phone numbers, logo / signature
- **Bank & GST:** bank account printed on invoices, GST rates, SAC code
- **LR, invoice & PDF:** LR / invoice titles, terms and declarations
- **Numbering:** the next LR and invoice numbers (both start at 1, e.g. set 436 to continue from your paper book)

New LRs and invoices print exactly what is saved here.

## 3. Login, logout and using it from phones / other PCs

Every page (Dashboard, LR, Trips, Invoices, Receipts, Notes, Ledger, Expenses, Vendor payments,
Reports, Import/Export, Documents, Alerts, Settings, Backup…) needs the owner login. Typing a page
address without logging in goes to the login page; every data request without a login is refused
by the server (HTTP 401). A login lasts `APP_SESSION_HOURS` (default 12 h) and survives page
refreshes and server restarts. **Log out** is in the top bar.

- **Online (Vercel), recommended for phones:** see [DEPLOY.md](DEPLOY.md) (environment
  variables, region, migrations, limits). The connection is HTTPS, so the password is encrypted.
- **Shop network:** in `.env` set `HOST=0.0.0.0` and open `http://<this-PC's-IP>:8080` on the
  phone. This is plain HTTP: anyone on the same Wi-Fi who captures traffic could see the password,
  so only use it on a network you trust (the server prints a warning).

Too many wrong passwords (5 from one address, or 50 in total, within 15 minutes) blocks further
attempts for up to 15 minutes.

## 4. Backups

**Backup** page → download a full backup file regularly and keep a copy off this PC.
Restoring automatically takes a safety copy first.

## Developer commands

| Command | What it does |
|---|---|
| `npm run dev` | API (port 8787) + website on http://127.0.0.1:5173, one command (needs the owner login in `.env` too) |
| `npm run dev:watch` | Same, but the API restarts when server code changes |
| `npm run build` | Type-check + production build into `dist/` |
| `npm start` | Serve `dist/` + API on one address (port 8080) |
| `npm test` | Login & route protection, business workflow, security, PDF and GST tests on an in-memory database (uses its own test login, not your `.env`) |
| `npm run test:ui` | Real-browser test in Microsoft Edge, including login / logout (run `npm run build` first) |
| `npm run test:layout` | Every page (and the login page) at 4 screen sizes (run `npm run build` first) |
| `npm run typecheck` / `npm run lint` | Static checks |
| `npm run db:migrate` | Apply new migrations to `DATABASE_URL` |
| `npm run sql:bundle` | Regenerate `supabase/setup_all.sql` (for pasting into the Supabase SQL Editor) |
