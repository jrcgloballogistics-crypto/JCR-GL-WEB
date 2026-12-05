// Concatenates supabase/migrations/*.sql into supabase/setup_all.sql so the
// whole schema can be pasted into the Supabase SQL Editor in one go.
//   npm run sql:bundle
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = join(root, 'supabase', 'migrations');
const files = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
const out = [
  '-- GENERATED FILE: do not edit. Source: supabase/migrations/*.sql (npm run sql:bundle)',
  '-- Paste into Supabase Dashboard -> SQL Editor -> New query -> Run. Run ONCE on a new project.',
  '',
  ...files.map((f) => `-- >>>>>>>>>> ${f}\n${readFileSync(join(dir, f), 'utf8')}`),
].join('\n');
writeFileSync(join(root, 'supabase', 'setup_all.sql'), out);
console.log(`Wrote supabase/setup_all.sql from ${files.length} migrations`);
