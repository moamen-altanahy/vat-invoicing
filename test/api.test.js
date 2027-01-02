import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './helpers.js';
import { addDays } from '../dist/service.js';

process.env.AUDIT_KEY = process.env.AUDIT_KEY || 'test-audit-key';

let t, cust;
before(async () => {
  t = await setup();
  cust = (await t.call('POST', '/customers', { name: 'Test Co', tax_id: '1', payment_terms_days: 30 })).body;
});
after(() => t.teardown());

const newInvoice = async (extra = {}, price = 100000) =>
  (await t.call('POST', '/invoices', { customer_id: cust.id, items: [{ description: 'Work', qty: 1, unit_price_cents: price }], ...extra })).body;
const issued = async (extra, price) => (await t.call('POST', `/invoices/${(await newInvoice(extra, price)).id}/issue`)).body;

test('create draft computes 14% VAT and default due date from terms', async () => {
  const inv = await newInvoice({ issue_date: '2026-01-10' });
  assert.equal(inv.status, 'draft');
  assert.equal(inv.number, null);
  assert.equal(inv.subtotal_cents, 100000);
  assert.equal(inv.vat_cents, 14000);
  assert.equal(inv.total_cents, 114000);
  assert.equal(inv.due_date, '2026-02-09');
});

test('issuing assigns sequential numbers per year and cannot repeat', async () => {
  const a = await issued({ issue_date: '2031-03-01' });
  const b = await issued({ issue_date: '2031-04-01' });
  const c = await issued({ issue_date: '2032-01-01' });
  assert.equal(a.number, 'INV-2031-0001');
  assert.equal(b.number, 'INV-2031-0002');
  assert.equal(c.number, 'INV-2032-0001');
  const again = await t.call('POST', `/invoices/${a.id}/issue`);
  assert.equal(again.status, 409);
});

test('concurrent issuing never duplicates a number', async () => {
  const drafts = await Promise.all(Array.from({ length: 8 }, () => newInvoice({ issue_date: '2033-05-05' })));
  const res = await Promise.all(drafts.map((d) => t.call('POST', `/invoices/${d.id}/issue`)));
  const nums = res.map((r) => r.body.number).sort();
  assert.equal(new Set(nums).size, 8);
  assert.equal(nums[0], 'INV-2033-0001');
  assert.equal(nums[7], 'INV-2033-0008');
});

test('draft can be edited, issued invoice cannot', async () => {
  const d = await newInvoice();
  const e = await t.call('PUT', `/invoices/${d.id}`, { items: [{ description: 'New', qty: 2, unit_price_cents: 50000 }] });
  assert.equal(e.status, 200);
  assert.equal(e.body.total_cents, 114000);
  await t.call('POST', `/invoices/${d.id}/issue`);
  const e2 = await t.call('PUT', `/invoices/${d.id}`, { items: [{ description: 'X', qty: 1, unit_price_cents: 1 }] });
  assert.equal(e2.status, 409);
});

test('partial payments reduce balance; overpayment rejected; full payment marks paid', async () => {
  const today = new Date().toISOString().slice(0, 10);
  const inv = await issued({ issue_date: today, due_date: addDays(today, 30) }); // total 114000
  let r = await t.call('POST', `/invoices/${inv.id}/payments`, { amount_cents: 40000, paid_date: today });
  assert.equal(r.status, 201);
  assert.equal(r.body.paid_cents, 40000);
  assert.equal(r.body.balance_cents, 74000);
  assert.equal(r.body.payment_state, 'partial');
  r = await t.call('POST', `/invoices/${inv.id}/payments`, { amount_cents: 74001 });
  assert.equal(r.status, 409);
  r = await t.call('POST', `/invoices/${inv.id}/payments`, { amount_cents: 74000, paid_date: today });
  assert.equal(r.body.balance_cents, 0);
  assert.equal(r.body.payment_state, 'paid');
  assert.equal(r.body.payments.length, 2);
  r = await t.call('POST', `/invoices/${inv.id}/payments`, { amount_cents: 1 });
  assert.equal(r.status, 409);
});

test('payment validation', async () => {
  const inv = await issued();
  for (const amount_cents of [0, -5, 10.5, '100', null]) {
    assert.equal((await t.call('POST', `/invoices/${inv.id}/payments`, { amount_cents })).status, 400, String(amount_cents));
  }
  assert.equal((await t.call('POST', `/invoices/${inv.id}/payments`, { amount_cents: 100, paid_date: 'nope' })).status, 400);
  const draft = await newInvoice();
  assert.equal((await t.call('POST', `/invoices/${draft.id}/payments`, { amount_cents: 100 })).status, 409);
});

test('void: allowed only when unpaid; voided invoices leave the aging report', async () => {
  const a = await issued({ issue_date: '2034-01-01', due_date: '2034-01-10' });
  const paid = await issued({ issue_date: '2034-01-01', due_date: '2034-01-10' });
  await t.call('POST', `/invoices/${paid.id}/payments`, { amount_cents: 100, paid_date: '2034-01-02' });
  assert.equal((await t.call('POST', `/invoices/${paid.id}/void`)).status, 409);
  const v = await t.call('POST', `/invoices/${a.id}/void`);
  assert.equal(v.body.status, 'void');
  const ag = await t.call('GET', '/reports/aging?as_of=2034-02-01');
  const nums = ag.body.customers.flatMap((c) => c.invoices.map((i) => i.number));
  assert.ok(!nums.includes(a.number));
  assert.ok(nums.includes(paid.number));
});

test('validation errors give 400/404, not 500', async () => {
  assert.equal((await t.call('POST', '/invoices', { customer_id: 9999, items: [{ description: 'x', qty: 1, unit_price_cents: 1 }] })).status, 400);
  assert.equal((await t.call('POST', '/invoices', { customer_id: cust.id, items: [] })).status, 400);
  assert.equal((await t.call('POST', '/invoices', { customer_id: cust.id, items: [{ description: 'x', qty: 0, unit_price_cents: 1 }] })).status, 400);
  assert.equal((await t.call('POST', '/invoices', { customer_id: cust.id, items: [{ description: 'x', qty: 1, unit_price_cents: 1.5 }] })).status, 400);
  assert.equal((await t.call('POST', '/invoices', { customer_id: cust.id, issue_date: '2026-05-10', due_date: '2026-05-01', items: [{ description: 'x', qty: 1, unit_price_cents: 1 }] })).status, 400);
  assert.equal((await t.call('GET', '/invoices/99999')).status, 404);
  assert.equal((await t.call('GET', '/invoices/abc')).status, 400);
  assert.equal((await t.call('GET', '/reports/aging?as_of=garbage')).status, 400);
  assert.equal((await t.call('GET', '/nope')).status, 404);
});

test('PDF: draft refused, issued returns a valid PDF', async () => {
  const d = await newInvoice();
  assert.equal((await t.call('GET', `/invoices/${d.id}/pdf`)).status, 409);
  const inv = await issued();
  const r = await t.call('GET', `/invoices/${inv.id}/pdf`);
  assert.equal(r.status, 200);
  assert.match(r.ct, /application\/pdf/);
  assert.equal(r.body.subarray(0, 5).toString(), '%PDF-');
  assert.ok(r.body.length > 2000);
});

test('aging buckets: exact boundaries (as_of = 2040-06-30)', async () => {
  const asOf = '2040-06-30';
  const cases = [['b-current-today', 0, 'current'], ['b-future', -5, 'current'], ['b-1', 1, '1-30'], ['b-30', 30, '1-30'], ['b-31', 31, '31-60'],
    ['b-60', 60, '31-60'], ['b-61', 61, '61-90'], ['b-90', 90, '61-90'], ['b-91', 91, '90+']];
  const c = (await t.call('POST', '/customers', { name: 'Aging Co' })).body;
  const ids = {};
  for (const [label, overdue, bucket] of cases) {
    const due = addDays(asOf, -overdue);
    const inv = (await t.call('POST', '/invoices', { customer_id: c.id, issue_date: addDays(due, -10), due_date: due, notes: label, items: [{ description: label, qty: 1, unit_price_cents: 1000 }] })).body;
    const iss = (await t.call('POST', `/invoices/${inv.id}/issue`)).body;
    ids[iss.number] = [label, overdue, bucket];
  }
  const ag = (await t.call('GET', `/reports/aging?as_of=${asOf}`)).body;
  const cust = ag.customers.find((x) => x.customer_id === c.id);
  assert.equal(cust.invoices.length, cases.length);
  for (const line of cust.invoices) {
    const [label, overdue, bucket] = ids[line.number];
    assert.equal(line.bucket, bucket, label);
    assert.equal(line.days_overdue, Math.max(overdue, 0), label);
  }
  // each invoice totals 1140 piasters (1000 + 14%); "current" holds two: due today and due in the future
  assert.equal(cust.buckets.current, 2 * 1140);
  assert.equal(cust.buckets['1-30'], 2 * 1140);
  assert.equal(cust.buckets['31-60'], 2 * 1140);
  assert.equal(cust.buckets['61-90'], 2 * 1140);
  assert.equal(cust.buckets['90+'], 1140);
  assert.equal(cust.total_cents, 9 * 1140);
  assert.equal(cust.max_days_overdue, 91);
});

test('aging uses balance after partial payment, drops fully paid, and respects as_of for payments', async () => {
  const c = (await t.call('POST', '/customers', { name: 'Partial Co' })).body;
  const inv = (await t.call('POST', '/invoices', { customer_id: c.id, issue_date: '2041-01-01', due_date: '2041-01-31', items: [{ description: 'x', qty: 1, unit_price_cents: 100000 }] })).body;
  await t.call('POST', `/invoices/${inv.id}/issue`);
  await t.call('POST', `/invoices/${inv.id}/payments`, { amount_cents: 50000, paid_date: '2041-02-10' });
  const find = async (asOf) => (await t.call('GET', `/reports/aging?as_of=${asOf}`)).body.customers.find((x) => x.customer_id === c.id);
  assert.equal((await find('2041-02-05')).total_cents, 114000);           // before the payment
  const after = await find('2041-03-05');                                   // 33 days overdue, 50000 paid
  assert.equal(after.total_cents, 64000);
  assert.equal(after.buckets['31-60'], 64000);
  await t.call('POST', `/invoices/${inv.id}/payments`, { amount_cents: 64000, paid_date: '2041-03-06' });
  assert.equal(await find('2041-03-10'), undefined);                       // fully paid: gone
  assert.equal((await find('2041-03-05')).total_cents, 64000);              // history still reproducible
});

test('API key is enforced when API_KEY is set', async () => {
  process.env.API_KEY = 'secret';
  try {
    assert.equal((await t.call('GET', '/customers')).status, 401);
  } finally { delete process.env.API_KEY; }
  assert.equal((await t.call('GET', '/customers')).status, 200);
});

test('health reports the database connection', async () => {
  const r = await t.call('GET', '/health');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { ok: true, database: true });
});

test('a draft can be deleted, an issued invoice cannot', async () => {
  const d = await newInvoice({ issue_date: '2035-01-01' });
  const del = await t.call('DELETE', `/invoices/${d.id}`);
  assert.equal(del.status, 200);
  assert.equal(del.body.deleted, true);
  assert.equal((await t.call('GET', `/invoices/${d.id}`)).status, 404);
  const iss = await issued({ issue_date: '2035-02-01' });
  const bad = await t.call('DELETE', `/invoices/${iss.id}`);
  assert.equal(bad.status, 409);
});

test('editing a draft replaces items, totals and notes', async () => {
  const d = await newInvoice({ issue_date: '2036-01-01', notes: 'first' }, 100000);
  const up = await t.call('PUT', `/invoices/${d.id}`, { notes: '', items: [{ description: 'Other work', qty: 2, unit_price_cents: 50000 }] });
  assert.equal(up.status, 200);
  assert.equal(up.body.subtotal_cents, 100000);
  assert.equal(up.body.vat_cents, 14000);
  assert.equal(up.body.notes, '');
  assert.equal(up.body.items[0].description, 'Other work');
  const locked = await issued({ issue_date: '2036-02-01' });
  const no = await t.call('PUT', `/invoices/${locked.id}`, { items: [{ description: 'x', qty: 1, unit_price_cents: 1 }] });
  assert.equal(no.status, 409);
});

test('the example flag is stored and returned', async () => {
  const c = (await t.call('POST', '/customers', { name: 'Example Co', is_example: true })).body;
  assert.equal(c.is_example, true);
  const inv = (await t.call('POST', '/invoices', { customer_id: c.id, is_example: true, items: [{ description: 'Work', qty: 1, unit_price_cents: 1000 }] })).body;
  assert.equal(inv.is_example, true);
});

test('every successful change writes an audit row with its request id', async () => {
  const before = (await t.call('GET', '/audit?limit=200')).body.length;
  const res = await t.call('POST', '/customers', { name: 'Audited Co' });
  assert.equal(res.status, 201);
  const rows = (await t.call('GET', '/audit?limit=200')).body;
  assert.equal(rows.length, before + 1, 'one row per successful change');
  const row = rows[0];
  assert.equal(row.action, 'POST /api/customers');
  assert.ok(row.request_id, 'the row carries the request id that the response header shows');
});

test('a refused change writes no audit row', async () => {
  const before = (await t.call('GET', '/audit?limit=200')).body.length;
  const res = await t.call('POST', '/invoices', { customer_id: 999999, items: [] });
  assert.ok(res.status >= 400);
  const after = (await t.call('GET', '/audit?limit=200')).body.length;
  assert.equal(after, before, 'a rejected write changed nothing, so it is not in the audit log');
});
