// Backup and restore drill for a PostgreSQL project: export every table, import it into a scratch
// database created from the same schema, compare row counts, and keep the report. Exit code is the verdict.
//
//   node scripts/restore-drill.mjs <source-url> --schema db/schema.sql --out docs/restore-drill.json
import fs from 'node:fs';
import pg from 'pg';

const args = process.argv.slice(2);
const sourceUrl = args[0];
const arg = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i > -1 ? args[i + 1] : fallback;
};
const schemaPath = arg('schema', 'db/schema.sql');
const out = arg('out', null);
const scratchName = 'restore_drill_' + Date.now();

const report = { ok: false, source: sourceUrl.replace(/:[^:@/]+@/, ':***@'), startedAt: new Date().toISOString() };

async function tables(client) {
  const { rows } = await client.query(
    "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name");
  return rows.map((r) => r.table_name);
}

let source, scratch, admin;
try {
  source = new pg.Client({ connectionString: sourceUrl });
  await source.connect();
  const names = await tables(source);
  const data = {};
  const counts = {};
  for (const t of names) {
    const { rows } = await source.query(`SELECT * FROM "${t}"`);
    data[t] = rows;
    counts[t] = rows.length;
  }
  const adminUrl = new URL(sourceUrl);
  const dbName = adminUrl.pathname.replace(/^\//, '');
  adminUrl.pathname = '/postgres';
  admin = new pg.Client({ connectionString: adminUrl.toString() });
  await admin.connect();
  await admin.query(`CREATE DATABASE "${scratchName}"`);
  const scratchUrl = new URL(sourceUrl);
  scratchUrl.pathname = '/' + scratchName;
  scratch = new pg.Client({ connectionString: scratchUrl.toString() });
  await scratch.connect();
  await scratch.query(fs.readFileSync(schemaPath, 'utf8'));
  for (const t of names) {
    for (const row of data[t]) {
      const cols = Object.keys(row);
      const marks = cols.map((_, i) => '$' + (i + 1)).join(', ');
      const list = cols.map((c) => '"' + c + '"').join(', ');
      await scratch.query(`INSERT INTO "${t}" (${list}) VALUES (${marks})`, Object.values(row));
    }
  }
  const restored = {};
  for (const t of names) {
    const { rows } = await scratch.query(`SELECT COUNT(*)::int AS n FROM "${t}"`);
    restored[t] = rows[0].n;
  }
  report.tables = counts;
  report.restored = restored;
  report.rows = Object.values(counts).reduce((a, b) => a + b, 0);
  report.ok = JSON.stringify(counts) === JSON.stringify(restored) && report.rows > 0;
  report.summary = report.ok
    ? `backup and restore drill run ${report.startedAt}: ${names.length} tables and ${report.rows} rows exported from the live database and re-imported into a scratch database built from the same schema, row counts identical`
    : 'the restored copy does not match the live database';
  report.database = dbName;
} catch (e) {
  report.error = String((e && e.message) || e).slice(0, 300);
} finally {
  if (scratch) { try { await scratch.end(); } catch (e) {} }
  if (admin) {
    try { await admin.query(`DROP DATABASE IF EXISTS "${scratchName}"`); await admin.end(); } catch (e) {}
  }
  if (source) { try { await source.end(); } catch (e) {} }
  report.finishedAt = new Date().toISOString();
  const text = JSON.stringify(report, null, 2);
  if (out) { fs.mkdirSync(out.replace(/\/[^/]+$/, '') || '.', { recursive: true }); fs.writeFileSync(out, text + '\n'); }
  console.log(text);
  process.exit(report.ok ? 0 : 1);
}
