import pg from 'pg';
// Return DATE columns as 'YYYY-MM-DD' strings and bigint as numbers (safe: piasters << 2^53).
pg.types.setTypeParser(1082, (v: string) => v);
pg.types.setTypeParser(20, (v: string) => Number(v));
pg.types.setTypeParser(1700, (v: string) => Number(v));

export type Pool = pg.Pool;

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS audit (
  id SERIAL PRIMARY KEY,
  ts TIMESTAMPTZ NOT NULL DEFAULT now(),
  action TEXT NOT NULL,
  target TEXT,
  request_id TEXT,
  ip TEXT,
  detail JSONB
);
CREATE INDEX IF NOT EXISTS idx_audit_ts ON audit(ts DESC);
CREATE TABLE IF NOT EXISTS customers (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  tax_id TEXT,
  email TEXT,
  address TEXT,
  payment_terms_days INT NOT NULL DEFAULT 30 CHECK (payment_terms_days >= 0),
  is_example BOOLEAN NOT NULL DEFAULT FALSE
);
CREATE TABLE IF NOT EXISTS invoice_counters (
  year INT PRIMARY KEY,
  last_seq INT NOT NULL
);
CREATE TABLE IF NOT EXISTS invoices (
  id SERIAL PRIMARY KEY,
  number TEXT UNIQUE,
  customer_id INT NOT NULL REFERENCES customers(id),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','issued','void')),
  issue_date DATE NOT NULL,
  due_date DATE NOT NULL,
  notes TEXT,
  vat_rate_percent INT NOT NULL DEFAULT 14,
  subtotal_cents BIGINT NOT NULL DEFAULT 0,
  vat_cents BIGINT NOT NULL DEFAULT 0,
  total_cents BIGINT NOT NULL DEFAULT 0,
  is_example BOOLEAN NOT NULL DEFAULT FALSE,
  CHECK (due_date >= issue_date)
);
CREATE TABLE IF NOT EXISTS invoice_items (
  id SERIAL PRIMARY KEY,
  invoice_id INT NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  position INT NOT NULL,
  description TEXT NOT NULL,
  qty NUMERIC(12,3) NOT NULL CHECK (qty > 0),
  unit_price_cents BIGINT NOT NULL CHECK (unit_price_cents >= 0)
);
CREATE TABLE IF NOT EXISTS payments (
  id SERIAL PRIMARY KEY,
  invoice_id INT NOT NULL REFERENCES invoices(id),
  amount_cents BIGINT NOT NULL CHECK (amount_cents > 0),
  paid_date DATE NOT NULL,
  method TEXT NOT NULL DEFAULT 'bank_transfer',
  reference TEXT
);
CREATE INDEX IF NOT EXISTS idx_invoices_customer ON invoices(customer_id);
CREATE INDEX IF NOT EXISTS idx_payments_invoice ON payments(invoice_id);
-- list and aging both filter by status and sort by date
CREATE INDEX IF NOT EXISTS idx_invoices_status_issue ON invoices(status, issue_date);
-- aging sums payments per invoice up to a date
CREATE INDEX IF NOT EXISTS idx_payments_invoice_date ON payments(invoice_id, paid_date);
-- items are always read in position order for one invoice
CREATE INDEX IF NOT EXISTS idx_items_invoice_position ON invoice_items(invoice_id, position);
-- rename the old flag on databases created before this version
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='customers' AND column_name='is_demo') THEN
    ALTER TABLE customers RENAME COLUMN is_demo TO is_example;
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='invoices' AND column_name='is_demo') THEN
    ALTER TABLE invoices RENAME COLUMN is_demo TO is_example;
  END IF;
END $$;
`;

const CONNECTION_ERRORS = new Set([
  'ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN',
  '57P01', '57P02', '57P03', '08000', '08003', '08006',
]);
const isConnErr = (e: unknown): boolean => {
  const err = e as { code?: string; message?: string };
  return !!err && (CONNECTION_ERRORS.has(err.code ?? '') || /terminat|timeout|connect/i.test(err.message ?? ''));
};
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

// A hosted PostgreSQL can sleep when idle and refuse the first connection after a pause,
// so every query and every pooled connection retries a couple of times before failing.
export function makePool(connectionString: string, { max = 5 }: { max?: number } = {}): Pool {
  const pool = new pg.Pool({ connectionString, max, connectionTimeoutMillis: 8000, idleTimeoutMillis: 10000 });
  pool.on('error', (e: Error) => console.error('idle db client error:', e.message)); // e.g. DB stopped during shutdown
  const rawQuery = pool.query.bind(pool) as (...args: unknown[]) => Promise<pg.QueryResult>;
  (pool as unknown as { query: unknown }).query = async (...args: unknown[]): Promise<pg.QueryResult> => {
    let lastErr: unknown;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        return await rawQuery(...args);
      } catch (e) {
        lastErr = e;
        if (!isConnErr(e)) throw e;
        await sleep(200 * (attempt + 1));
      }
    }
    throw lastErr;
  };
  const rawConnect = pool.connect.bind(pool) as (cb?: unknown) => unknown;
  // Keep the callback form intact: pg's own Pool.query uses it internally.
  (pool as unknown as { connect: unknown }).connect = (cb?: unknown): unknown => {
    if (typeof cb === 'function') return rawConnect(cb);
    return (async () => {
      let lastErr: unknown;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          return await (rawConnect() as Promise<pg.PoolClient>);
        } catch (e) {
          lastErr = e;
          if (!isConnErr(e)) throw e;
          await sleep(200 * (attempt + 1));
        }
      }
      throw lastErr;
    })();
  };
  return pool;
}

export async function migrate(pool: Pool): Promise<void> {
  await pool.query(SCHEMA);
}
