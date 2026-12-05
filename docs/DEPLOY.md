# Deploying SSCR TMS on Vercel

One Vercel project serves both parts:

```
Browser ──► Vercel
            ├─ /lr, /billing, / …  → middleware.ts: no valid login cookie → 302 /login
            │                         otherwise the website (Vite build in dist/, every page → index.html)
            ├─ /login, /assets/*   → the website (login page + compiled app code, no business data)
            └─ /api/*              → ONE function: api/index.ts (the Hono API in server/)
                                       ├─ no valid session → 401 (except login / logout / me / health)
                                       └─► Supabase PostgreSQL (transaction pooler, port 6543)
```

Your PC setup is unchanged: `npm run dev` and `npm start` work exactly as before.

## What is configured in this folder

| File | Purpose |
|---|---|
| `vercel.json` | Vite build → `dist/`; `/api/*` → `api/index.ts`; all other paths → `index.html`; function region `icn1` (Seoul, same region as the database); 60 s time limit; security & cache headers |
| `api/index.ts` | The function. Answers 503 if `OWNER_EMAIL` / `OWNER_PASSWORD` / `APP_SESSION_SECRET` are missing or too weak, or `DATABASE_URL` is not Postgres, or the database schema is older than the code |
| `middleware.ts` | Vercel Routing Middleware: checks the login cookie (signature + expiry) before serving any page; without it every page except `/login` redirects to `/login`. Fails closed if the login settings are missing |
| `.vercelignore` | Keeps `.env`, local data and test output out of CLI uploads |
| `server/schema.ts` | `LATEST_MIGRATION` = the migration the code needs (a test fails if you forget to update it) |
| `npm run check:vercel` | Compiles the API file-by-file like Vercel does and runs it in plain Node.js |

## Environment variables (Vercel → Project → Settings → Environment Variables)

| Name | Value | Environments |
|---|---|---|
| `DATABASE_URL` | Supabase **transaction pooler** URI: Supabase → Connect → *Transaction pooler* → `postgresql://postgres.<ref>:<password>@aws-0-<region>.pooler.supabase.com:6543/postgres` | Production (and Preview if you use it) |
| `OWNER_EMAIL` | The owner's login email | Production (and Preview) |
| `OWNER_PASSWORD` | The owner's login password, 8+ characters (12+ recommended) | Production (and Preview) |
| `APP_SESSION_SECRET` | 32+ random characters, different from the password. Generate: `node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"` | Production (and Preview) |
| `APP_SESSION_HOURS` | Optional. Hours a login lasts, 1–720 (default 12) | Optional |

Never put these in the code or in Git. `.env` on your PC is git-ignored. Mark `OWNER_PASSWORD` and
`APP_SESSION_SECRET` as **Sensitive** in Vercel. Use a different `APP_SESSION_SECRET` for Preview if
Preview deployments share the production database, so a Preview login cookie cannot open Production.

**Remove `APP_ACCESS_KEY`** from Vercel if it is still set. It is no longer used.

### Changing the login email or password

1. Vercel → Project → Settings → Environment Variables → edit `OWNER_EMAIL` and/or `OWNER_PASSWORD`
   (or `APP_SESSION_SECRET` to log every device out without changing the login).
2. **Redeploy** (Deployments → ⋯ on the latest → Redeploy). Environment variable changes only
   reach new deployments.
3. After the redeploy the old login stops working and every phone / PC is logged out (the session
   cookie's signature depends on all three values). Log in again with the new values.

### Upgrading from the APP_ACCESS_KEY version

1. Run `npm run db:migrate` from your PC against the Supabase database (adds the
   `auth_sessions` / `auth_login_failures` tables: hashed session ids and failed-login counts only.
   No email or password is stored).
2. Add `OWNER_EMAIL`, `OWNER_PASSWORD`, `APP_SESSION_SECRET` in Vercel; remove `APP_ACCESS_KEY`.
3. Redeploy and open the site: you should see the login page. After deploying, check that opening
   e.g. `https://<your-site>/settings` in a private window goes to `/login`, and that
   `https://<your-site>/api/lrs` answers 401.

**Region:** the function runs in `icn1` (Seoul) because the Supabase project is in Seoul (`ap-northeast-2`).
Every screen makes several database queries; far apart they add ~170 ms each (measured: alerts 4.5 s with the
function and database in different regions vs. milliseconds within one region). Always keep the function next to
the database: if you move the database, change `"regions"` in `vercel.json` to match (e.g. Mumbai `ap-south-1`
→ `["bom1"]`, Tokyo `ap-northeast-1` → `["hnd1"]`).

## Database migrations (schema changes)

Migrations are **never** run by Vercel. You run them from your PC before deploying code that needs them:

```powershell
npm run db:migrate -- --dry-run   # shows what would change, changes nothing
npm run db:migrate                # applies only the missing migrations
```

Safety: each migration runs in a transaction (all or nothing); applied migrations are never re-run or removed;
a database lock lets only one process migrate at a time. If you deploy code before migrating, the site answers
"The database needs an update…" instead of running against an old schema, and recovers by itself once you migrate.

For migrations, the `.env` on your PC may use the session pooler (port 5432) or the direct connection.

## Limits on Vercel (and what to do)

| Limit | Effect | What to do |
|---|---|---|
| Uploads ≤ 4.5 MB per request | Larger document uploads or backup restores are refused with a clear message | Compress scans; restore large backups from the office PC with `npm start` (same `DATABASE_URL`) |
| 60 s per request | Very large imports may time out | Import big Excel files in parts, or from the office PC |
| Downloads | Backups and documents are streamed, so size is not limited | — |

## Checks before deploying

```powershell
npm run typecheck
npm run lint
npm test                 # includes the Vercel entry tests
npm run build
npm run check:vercel     # API compiled file-by-file and run like on Vercel
npm run test:ui          # real browser, login + full workflow + logout
npm run test:layout      # every page at 4 screen sizes
npm run db:migrate -- --dry-run
```
