import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setup } from './helpers.js';
import { exportStar } from '../dist/star.js';

process.env.AUDIT_KEY = process.env.AUDIT_KEY || 'test-audit-key';

let t, dir;
before(async () => {
  t = await setup();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'star-'));
});
after(async () => { await t.teardown(); fs.rmSync(dir, { recursive: true, force: true }); });

const read = (name) => {
  const text = fs.readFileSync(path.join(dir, name + '.csv'), 'utf8').trim();
  const [header, ...rows] = text.split('\n');
  return { header: header.split(','), rows: rows.filter(Boolean).map((r) => r.split(',')) };
};

const cust = async (name, terms = 30) =>
  (await t.call('POST', '/customers', { name, tax_id: '1', payment_terms_days: terms })).body;

const invoice = async (customer_id, date, price = 100000) =>
  (await t.call('POST', '/invoices', { customer_id, issue_date: date, items: [{ description: 'Work', qty: 1, unit_price_cents: price }] })).body;

test('the export writes one row per row in the database', async () => {
  const c = await cust('Star Co');
  const inv = await invoice(c.id, '2033-02-10');
  await t.call('POST', `/invoices/${inv.id}/issue`);
  await t.call('POST', `/invoices/${inv.id}/payments`, { amount_cents: 50000, paid_date: '2033-03-01', method: 'cash' });

  const counts = await exportStar(t.pool, dir);
  const q = async (sql) => (await t.pool.query(sql)).rows[0].n;
  assert.equal(counts.fact_invoice, await q('SELECT COUNT(*)::int AS n FROM invoices'));
  assert.equal(counts.fact_payment, await q('SELECT COUNT(*)::int AS n FROM payments'));
  assert.equal(counts.dim_customer, await q('SELECT COUNT(*)::int AS n FROM customers'));
  const dates = await q('SELECT COUNT(DISTINCT d)::int AS n FROM (SELECT issue_date AS d FROM invoices UNION SELECT due_date FROM invoices UNION SELECT paid_date FROM payments) x');
  assert.equal(counts.dim_date, dates);
});

test('every fact key has its dimension row', async () => {
  const customers = new Set(read('dim_customer').rows.map((r) => r[0]));
  const dates = new Set(read('dim_date').rows.map((r) => r[0]));
  const invoices = new Set(read('fact_invoice').rows.map((r) => r[0]));

  for (const row of read('fact_invoice').rows) {
    assert.ok(customers.has(row[2]), `invoice ${row[0]} points at a missing customer ${row[2]}`);
    assert.ok(dates.has(row[3]), `invoice ${row[0]} points at a missing date ${row[3]}`);
  }
  for (const row of read('fact_payment').rows) {
    assert.ok(invoices.has(row[1]), `payment ${row[0]} points at a missing invoice ${row[1]}`);
    assert.ok(customers.has(row[2]), `payment ${row[0]} points at a missing customer ${row[2]}`);
    assert.ok(dates.has(row[3]), `payment ${row[0]} points at a missing date ${row[3]}`);
  }
});

test('the invoice fact carries what a margin and aging model needs', async () => {
  const { header, rows } = read('fact_invoice');
  for (const col of ['invoice_id', 'customer_id', 'date_key', 'due_date', 'status', 'vat_cents', 'total_cents', 'paid_cents', 'outstanding_cents']) {
    assert.ok(header.includes(col), `fact_invoice is missing ${col}`);
  }
  const paid = rows.filter((r) => Number(r[header.indexOf('paid_cents')]) > 0);
  assert.ok(paid.length >= 1, 'no paid invoice in the fact, so the model cannot show aging');
  for (const r of paid) {
    const total = Number(r[header.indexOf('total_cents')]);
    const got = Number(r[header.indexOf('paid_cents')]);
    const left = Number(r[header.indexOf('outstanding_cents')]);
    assert.equal(total - got, left);
  }
});
