/**
 * Local server: serves the built website (dist/) and the API on ONE address.
 *   npm start                      -> http://localhost:8080   (only this computer)
 *   npm run dev                    -> API on 127.0.0.1:8787, website via Vite on :5173
 * Environment (.env, see .env.example):
 *   DATABASE_URL   postgres://… (Supabase) | pglite:<folder> (local) | unset = local default folder
 *   PORT           default 8080
 *   HOST           default 127.0.0.1 (only this computer); 0.0.0.0 = shop network
 *   OWNER_EMAIL / OWNER_PASSWORD / APP_SESSION_SECRET   owner login (required, see server/auth.ts)
 */
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { connect } from './db.js';
import { migrate } from './migrate.js';
import { createApp } from './app.js';
import { authConfigFromEnv, pageGate } from './auth.js';
import { databaseUrl, describeDb, loadEnv } from './env.js';

async function main() {
  loadEnv();
  const port = Number(process.env.PORT ?? 8080);
  const host = process.env.HOST ?? '127.0.0.1';
  const local = host === '127.0.0.1' || host === 'localhost';
  const authEnv = authConfigFromEnv(process.env);
  if ('error' in authEnv) throw new Error(`${authEnv.error} Add them to .env and start again.`);
  if (process.env.APP_ACCESS_KEY) console.warn('[auth] APP_ACCESS_KEY is no longer used (owner login replaced it); you can delete it from .env.');
  if (!local) console.warn('[auth] Listening on the network over plain HTTP: the login password is sent unencrypted on this network. Use HTTPS (e.g. Vercel) for internet access.');

  const url = databaseUrl((s) => console.log(s));
  console.log(`[db] connecting: ${describeDb(url)}`);
  const db = await connect(url);
  const applied = await migrate(db, { log: (s) => console.log('[db]', s) });
  console.log(applied.length ? `[db] ${applied.length} migration(s) applied` : '[db] schema up to date');

  const app = createApp(db, { auth: authEnv.config, localOnly: local });
  const dist = join(process.cwd(), 'dist');
  const devMode = process.env.SSCR_DEV === '1';
  if (!devMode && existsSync(dist)) {
    app.use('/assets/*', serveStatic({ root: './dist' }));
    // Server-side page protection: without a valid session every page except /login redirects there.
    app.get('*', pageGate({ db, config: authEnv.config, now: Date.now }));
    app.get('*', serveStatic({ root: './dist', rewriteRequestPath: () => '/index.html' }));
  } else if (!devMode) {
    app.get('/', (c) => c.text('Website not built yet. Run "npm run build" (or use "npm run dev" while developing).'));
  }

  const server = serve({ fetch: app.fetch, port, hostname: host }, () => {
    const where = devMode ? `API at http://127.0.0.1:${port}/api` : `Transport Management System running at http://${local ? 'localhost' : host}:${port}`;
    console.log(`${where}  (database: ${db.kind}, owner login ON${local ? ', this computer only' : ''})`);
  });
  server.on('error', (e: NodeJS.ErrnoException) => {
    console.error(e.code === 'EADDRINUSE'
      ? `Port ${port} is already in use. Another copy of the server is probably running; close it (or set PORT in .env).`
      : `Server error: ${e.message}`);
    db.close().finally(() => process.exit(1));
  });

  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    server.close();
    await db.close().catch(() => {});
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

main().catch((e) => {
  console.error('Failed to start the server:', e?.message ?? e);
  process.exit(1);
});
