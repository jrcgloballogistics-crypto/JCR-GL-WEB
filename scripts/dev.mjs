// Development: API server on 127.0.0.1:8787 + Vite website on http://127.0.0.1:5173, in ONE command.
//   npm run dev            API runs normally (safe database shutdown on Ctrl+C)
//   npm run dev:watch      API restarts automatically when server code changes
// No shell is used (works the same in PowerShell, cmd and Git Bash).
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const tsxCli = require.resolve('tsx/cli');
const viteCli = join(process.cwd(), 'node_modules', 'vite', 'bin', 'vite.js');
const API_PORT = process.env.SSCR_API_PORT ?? '8787';
const WEB_PORT = process.env.SSCR_WEB_PORT ?? '5173';
const watch = process.argv.includes('--watch');

const run = (args, env = {}) =>
  spawn(process.execPath, args, { stdio: 'inherit', env: { ...process.env, ...env } });

const api = run([tsxCli, ...(watch ? ['watch', '--clear-screen=false'] : []), 'server/index.ts'], {
  PORT: API_PORT,
  HOST: '127.0.0.1',
  SSCR_DEV: '1',
});
const web = run([viteCli], { SSCR_API: `http://127.0.0.1:${API_PORT}`, SSCR_WEB_PORT: WEB_PORT });

let stopping = false;
function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  // Ctrl+C already reaches both children in a console; give the API time to close the database.
  setTimeout(() => {
    if (web.exitCode === null) web.kill();
    if (api.exitCode === null) api.kill();
    process.exit(code);
  }, 3000).unref();
  if (api.exitCode !== null && web.exitCode !== null) process.exit(code);
}
process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));

api.on('exit', (code) => {
  if (stopping) return;
  if (watch) { console.error(`\n[dev] API server stopped (code ${code}). Fix the error above and save a file to restart.`); return; }
  console.error(`\n[dev] The API server stopped (code ${code}); see the message above. Stopping the website too.`);
  stop(code || 1);
});
web.on('exit', (code) => { if (!stopping) stop(code ?? 0); });

// Tell the user when everything is really ready (or why not).
const started = Date.now();
(async () => {
  while (!stopping && Date.now() - started < 120_000) {
    try {
      const r = await fetch(`http://127.0.0.1:${API_PORT}/api/health`);
      if (r.ok) {
        console.log(`\n  Transport Management System is ready:  http://127.0.0.1:${WEB_PORT}\n`);
        return;
      }
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  if (!stopping) console.error('[dev] The API server did not answer within 2 minutes. Check the messages above.');
})();
