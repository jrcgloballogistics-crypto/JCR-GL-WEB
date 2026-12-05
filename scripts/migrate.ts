// Apply database migrations to DATABASE_URL (from .env or environment).
// Without DATABASE_URL it uses the same local database as `npm start` / `npm run dev`.
//   npm run db:migrate              apply pending migrations
//   npm run db:migrate -- --dry-run list pending migrations, change nothing
// For Supabase, prefer the SESSION pooler (port 5432) or direct connection for migrations.
import { connect } from '../server/db.js';
import { migrate } from '../server/migrate.js';
import { databaseUrl, describeDb, loadEnv } from '../server/env.js';

loadEnv();
const dryRun = process.argv.includes('--dry-run');
const url = databaseUrl();
console.log(`Database: ${describeDb(url)}${dryRun ? '  (dry run: nothing will be changed)' : ''}`);
const db = await connect(url);
try {
  const list = await migrate(db, { log: (s) => console.log('  ' + s), dryRun });
  if (dryRun) console.log(list.length ? `${list.length} migration(s) would be applied.` : 'Database is up to date.');
  else console.log(list.length ? `Applied ${list.length} migration(s).` : 'Database is up to date.');
} finally {
  await db.close();
}
