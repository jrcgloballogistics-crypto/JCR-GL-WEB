// Checks the API the way Vercel runs it: every .ts file compiled to .js on its own (no bundler),
// then loaded by plain Node.js as ES modules. Catches missing ".js" import extensions, imports
// of dev-only packages, and anything vercel.json excludes from the function.
//   npm run check:vercel
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = process.cwd();
const out = join(root, '.vercel-check');
const require = createRequire(import.meta.url);
let failed = 0;
const ok = (m) => console.log(`  ✔ ${m}`);
const fail = (m) => { failed++; console.log(`  ✖ ${m}`); };

console.log('1. Compile each file separately (like Vercel)');
rmSync(out, { recursive: true, force: true });
execFileSync(process.execPath, [require.resolve('typescript/bin/tsc'), '-p', 'tsconfig.server.json', '--noEmit', 'false', '--outDir', out], { stdio: 'inherit' });
ok('compiled to .vercel-check/');

console.log('2. Walk the import graph of api/index.js');
const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
const deps = new Set(Object.keys(pkg.dependencies ?? {}));
const vercel = JSON.parse(readFileSync('vercel.json', 'utf8'));
const excluded = (vercel.functions?.['api/index.ts']?.excludeFiles ?? '').match(/node_modules\/(@[^/]+\/?[^/,}*]*|[^/,}*]+)/g)?.map((s) => s.replace('node_modules/', '').replace(/\/$/, '')) ?? [];
const seen = new Set();
const packages = new Map(); // name -> static | dynamic
const ts = require('typescript');
function walk(file) {
  if (seen.has(file)) return;
  seen.add(file);
  const src = readFileSync(file, 'utf8');
  // TypeScript's own scanner: real import/export-from statements and import() calls only
  for (const { fileName: spec, pos } of ts.preProcessFile(src, true, true).importedFiles) {
    const dynamic = /import\s*\(\s*['"`]?$/.test(src.slice(Math.max(0, pos - 12), pos));
    if (!spec || spec.startsWith('node:')) continue;
    if (spec.startsWith('.')) {
      const target = resolve(dirname(file), spec);
      if (!existsSync(target)) { fail(`${relative(out, file)} imports "${spec}", which does not exist after compiling (missing .js extension?)`); continue; }
      walk(target);
    } else {
      const name = spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0];
      if (!packages.has(name) || !dynamic) packages.set(name, dynamic ? 'dynamic' : 'static');
    }
  }
}
walk(join(out, 'api', 'index.js'));
ok(`${seen.size} modules reachable from api/index.js`);
for (const [name, how] of packages) {
  if (!deps.has(name)) fail(`package "${name}" is used at run time but is not in "dependencies"`);
  if (excluded.includes(name) && how === 'static') fail(`package "${name}" is excluded by vercel.json but imported statically`);
}
if (!failed) ok(`run-time packages: ${[...packages].map(([n, h]) => (h === 'dynamic' ? `${n} (lazy)` : n)).join(', ')}`);

console.log('3. Load the compiled function in plain Node.js and call it');
const entry = await import(pathToFileURL(join(out, 'api', 'index.js')).href);
for (const m of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']) if (typeof entry[m] !== 'function') fail(`api/index.js does not export ${m}`);
const { connect } = await import(pathToFileURL(join(out, 'server', 'db.js')).href);
const { migrate } = await import(pathToFileURL(join(out, 'server', 'migrate.js')).href);
const db = await connect('memory:');
await migrate(db);
const OWNER = { OWNER_EMAIL: 'owner@check.local', OWNER_PASSWORD: 'check-vercel-password-123', APP_SESSION_SECRET: 'check-vercel-session-secret-0123456789abcdef' };
const handler = entry.makeHandler({ env: () => ({ ...OWNER, DATABASE_URL: 'memory:' }), connectDb: async () => db, allowLocalDatabase: true });
const base = { 'x-sscr-client': '1', 'content-type': 'application/json' };
const at = (path) => `https://example.vercel.app/api?__route=${path}`;
const loginRes = await handler(new Request(at('auth/login'), { method: 'POST', headers: base, body: JSON.stringify({ email: OWNER.OWNER_EMAIL, password: OWNER.OWNER_PASSWORD }) }));
const setCookie = loginRes.headers.get('set-cookie') ?? '';
const cookie = setCookie.split(';')[0];
if (loginRes.status !== 200 || !/^__Host-sscr_session=/.test(cookie) || !/HttpOnly/.test(setCookie) || !/Secure/.test(setCookie)) fail(`login → ${loginRes.status}, cookie "${setCookie.slice(0, 60)}"`);
else ok('login → 200, Secure HttpOnly __Host- session cookie');
const H = { ...base, cookie };
const call = async (path, init = {}) => handler(new Request(at(path), { headers: H, ...init }));
const checks = [
  ['GET health', await call('health'), 200],
  ['GET auth/me', await call('auth/me'), 200],
  ['GET settings', await call('settings'), 200],
  ['GET dashboard', await call('dashboard'), 200],
  ['GET lrs', await call('lrs'), 200],
  ['GET reports', await call('reports'), 200],
  ['POST party', await call('m/parties', { method: 'POST', body: JSON.stringify({ name: 'Compiled Check Party' }) }), 201],
  ['GET without login', await handler(new Request(at('settings'), { headers: base })), 401],
  ['wrong password', await handler(new Request(at('auth/login'), { method: 'POST', headers: base, body: JSON.stringify({ email: OWNER.OWNER_EMAIL, password: 'nope-nope-nope' }) })), 401],
];
for (const [label, res, want] of checks) (res.status === want ? ok : fail)(`${label} → ${res.status}${res.status === want ? '' : ` (expected ${want}) ${await res.text()}`}`);
await db.close();

rmSync(out, { recursive: true, force: true });
console.log(failed ? `\n${failed} problem(s) found` : '\nThe API runs correctly when compiled file-by-file, as on Vercel.');
process.exit(failed ? 1 : 0);
