// Write the dashboard's star schema from the live database:
//   DATABASE_URL=... node scripts/export-star.mjs [outDir]
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makePool } from '../dist/db.js';
import { exportStar } from '../dist/star.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const outDir = process.argv[2] || path.join(here, '..', 'data', 'star');
const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL is required: this exports the real database, not a sample');
  process.exit(1);
}
const pool = makePool(url);
try {
  const counts = await exportStar(pool, outDir);
  for (const [name, n] of Object.entries(counts)) console.log(`${name}: ${n} rows`);
  if (!counts.fact_invoice) { console.error('no invoices: the export is only headers'); process.exitCode = 1; }
} finally {
  await pool.end();
}
