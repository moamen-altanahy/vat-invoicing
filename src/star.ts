// The dashboard's star schema, exported from the database the app writes to.
//
// A BI tool wants one fact per business event and a dimension per thing you filter by. Nothing
// here is invented: every row comes from a table this service already keeps, and the file names,
// grain and keys are documented beside the CSVs in data/star/README.md.
import fs from 'node:fs';
import path from 'node:path';
import type { Pool } from './db.js';

type Spec = { name: string; sql: string };

// Dimensions first, then the facts that point at them. A dimension is written from what the
// facts reference, so the model never carries a key with no row behind it.
export const SPECS: Spec[] = [
  {
    name: 'dim_customer',
    sql: `SELECT id AS customer_id, name, tax_id, payment_terms_days FROM customers ORDER BY id`,
  },
  {
    name: 'dim_date',
    sql: `SELECT d::date AS date_key, EXTRACT(YEAR FROM d)::int AS year,
                 EXTRACT(QUARTER FROM d)::int AS quarter, EXTRACT(MONTH FROM d)::int AS month,
                 TO_CHAR(d, 'YYYY-MM') AS year_month
          FROM (SELECT issue_date AS d FROM invoices
                UNION SELECT due_date FROM invoices
                UNION SELECT paid_date FROM payments) AS dates
          ORDER BY 1`,
  },
  {
    name: 'fact_invoice',
    sql: `SELECT i.id AS invoice_id, i.number, i.customer_id, i.issue_date AS date_key,
                 i.due_date, i.status, i.vat_rate_percent, i.subtotal_cents, i.vat_cents,
                 i.total_cents, COALESCE(p.paid_cents, 0) AS paid_cents,
                 i.total_cents - COALESCE(p.paid_cents, 0) AS outstanding_cents
          FROM invoices i
          LEFT JOIN (SELECT invoice_id, SUM(amount_cents) AS paid_cents FROM payments GROUP BY invoice_id) p
                 ON p.invoice_id = i.id
          ORDER BY i.id`,
  },
  {
    name: 'fact_payment',
    sql: `SELECT p.id AS payment_id, p.invoice_id, i.customer_id, p.paid_date AS date_key,
                 p.method, p.amount_cents
          FROM payments p JOIN invoices i ON i.id = p.invoice_id
          ORDER BY p.id`,
  },
];

const quote = (v: unknown): string => {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  const s = String(v);
  return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
};

export async function exportStar(pool: Pool, outDir: string): Promise<Record<string, number>> {
  fs.mkdirSync(outDir, { recursive: true });
  const counts: Record<string, number> = {};
  for (const spec of SPECS) {
    const { rows, fields } = await pool.query(spec.sql);
    const header = (fields || []).map((f: { name: string }) => f.name).join(',');
    const body = rows.map((r: Record<string, unknown>) => Object.values(r).map(quote).join(',')).join('\n');
    fs.writeFileSync(path.join(outDir, spec.name + '.csv'), header + '\n' + (body ? body + '\n' : ''), 'utf8');
    counts[spec.name] = rows.length;
  }
  return counts;
}
