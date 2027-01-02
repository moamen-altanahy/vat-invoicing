// A real transaction that fails on purpose, so a visitor can watch a rollback instead of reading about one.
// It counts the customers table, inserts a probe row, raises, rolls back, and counts again: the two
// numbers are the evidence, and they must match.
import type { Pool } from 'pg';

export interface RollbackProbeResult {
  table: string;
  before: number;
  after: number;
  inserted: boolean;
  error: string | null;
  note: string;
}

export async function rollbackProbe(pool: Pool): Promise<RollbackProbeResult> {
  const client = await pool.connect();
  try {
    const before = (await client.query<{ n: number }>('SELECT COUNT(*)::int AS n FROM customers')).rows[0].n;
    let failed: string | null = null;
    try {
      await client.query('BEGIN');
      await client.query('INSERT INTO customers (name) VALUES ($1)', ['demo rollback probe']);
      throw new Error('the demo fails on purpose, right after the insert');
    } catch (e) {
      failed = (e as Error).message;
      await client.query('ROLLBACK');
    }
    const after = (await client.query<{ n: number }>('SELECT COUNT(*)::int AS n FROM customers')).rows[0].n;
    return {
      table: 'customers',
      before,
      after,
      inserted: false,
      error: failed,
      note: 'a real transaction: the insert ran, then failed, then rolled back',
    };
  } finally {
    client.release();
  }
}
