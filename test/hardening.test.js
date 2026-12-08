// Request handling: headers, method and content-type answers, page limits, and the
// single-pass payment join that replaced the per-row subquery.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './helpers.js';

let t, cust;
before(async () => {
  t = await setup();
  cust = (await t.call('POST', '/customers', { name: 'Hardening Co', payment_terms_days: 30 })).body;
});
after(() => t.teardown());

const draft = async (price = 50000) =>
  (await t.call('POST', '/invoices', {
    customer_id: cust.id,
    items: [{ description: 'Service', qty: 1, unit_price_cents: price }],
  })).body;

test('security headers and a request id are on every response', async () => {
  const r = await t.raw('GET', '/health');
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(r.headers.get('x-frame-options'), 'DENY');
  assert.equal(r.headers.get('referrer-policy'), 'same-origin');
  assert.ok(r.headers.get('x-request-id'));
  assert.equal(r.headers.get('x-powered-by'), null);
});

test('the caller request id is echoed back', async () => {
  const r = await t.raw('GET', '/health', { headers: { 'x-request-id': 'trace-me-123' } });
  assert.equal(r.headers.get('x-request-id'), 'trace-me-123');
});

test('a wrong method on a known path is 405, an unknown path is 404', async () => {
  const wrong = await t.raw('PATCH', '/customers');
  assert.equal(wrong.status, 405);
  assert.match(wrong.text, /not allowed/);
  const missing = await t.raw('GET', '/does-not-exist');
  assert.equal(missing.status, 404);
});

test('only JSON bodies are accepted', async () => {
  const r = await t.raw('POST', '/customers', { body: 'name=Plain', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  assert.equal(r.status, 415);
});

test('an oversized body is refused with 413', async () => {
  const big = JSON.stringify({ name: 'x'.repeat(300 * 1024) });
  const r = await t.raw('POST', '/customers', { body: big, headers: { 'content-type': 'application/json' } });
  assert.equal(r.status, 413);
});

test('page limits are validated and reported', async () => {
  const bad = await t.call('GET', '/invoices?limit=0');
  assert.equal(bad.status, 400);
  const badOffset = await t.call('GET', '/invoices?offset=-1');
  assert.equal(badOffset.status, 400);
  for (let i = 0; i < 3; i++) await draft();
  const page = await t.raw('GET', '/invoices?limit=2');
  assert.equal(page.status, 200);
  assert.equal(JSON.parse(page.text).length, 2);
  assert.ok(Number(page.headers.get('x-total-count')) >= 3);
  const past = await t.call('GET', '/invoices?offset=9999');
  assert.equal(past.status, 200);
  assert.deepEqual(past.body, []);
});

test('an unknown status filter is a 400, not an empty list', async () => {
  const r = await t.call('GET', '/invoices?status=paid');
  assert.equal(r.status, 400);
});

test('the list agrees with the single-invoice read for every row', async () => {
  const inv = await draft(25000);
  await t.call('POST', `/invoices/${inv.id}/issue`);
  await t.call('POST', `/invoices/${inv.id}/payments`, { amount_cents: 5000, paid_date: new Date().toISOString().slice(0, 10) });
  const list = (await t.call('GET', '/invoices?limit=200')).body;
  for (const row of list) {
    const one = (await t.call('GET', `/invoices/${row.id}`)).body;
    assert.equal(row.paid_cents, one.paid_cents, `paid mismatch on invoice ${row.id}`);
    assert.equal(row.balance_cents, one.balance_cents, `balance mismatch on invoice ${row.id}`);
    assert.equal(row.payment_state, one.payment_state, `state mismatch on invoice ${row.id}`);
  }
});

test('customer list carries a total count too', async () => {
  const r = await t.raw('GET', '/customers?limit=1');
  assert.equal(r.status, 200);
  assert.ok(Number(r.headers.get('x-total-count')) >= 1);
});
