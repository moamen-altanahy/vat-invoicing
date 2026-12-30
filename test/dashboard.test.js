// The analytics dashboard: its own routes, its own page, and aggregates that add up.
//
// These hold the contract the page relies on: the gauge's percentage is collected over invoiced,
// every breakdown sums to its summary, the aging buckets cover every open invoice exactly once, and
// the Power BI export is a file Excel can open.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './helpers.js';

let t, cust;

const get = async (path) => {
  const r = await fetch(t.root + path);
  return { status: r.status, text: await r.text(), headers: r.headers };
};
const json = async (path) => JSON.parse((await get(path)).text);

before(async () => {
  t = await setup();
  cust = (await t.call('POST', '/customers', { name: 'Dash Co', payment_terms_days: 30 })).body;
  const mk = async (price, issue, extra = {}) => {
    const inv = (await t.call('POST', '/invoices', {
      customer_id: cust.id,
      issue_date: issue,
      items: [{ description: 'Work', qty: 1, unit_price_cents: price }],
      ...extra,
    })).body;
    return (await t.call('POST', `/invoices/${inv.id}/issue`)).body;
  };
  const a = await mk(100000, '2026-01-10');            // 114,000 total
  const b = await mk(200000, '2026-04-02');            // 228,000 total
  await t.call('POST', `/invoices/${a.id}/payments`, { amount_cents: 57000, paid_date: '2026-01-20' });
  await t.call('POST', `/invoices/${b.id}/payments`, { amount_cents: 114000, paid_date: '2026-04-20' });
});
after(() => t.teardown());

test('the dashboard page is its own route, in English, with no CDN', async () => {
  const r = await get('/dashboard');
  assert.equal(r.status, 200);
  assert.match(r.text, /<html lang="en"/);
  for (const marker of ['id="segments"', 'id="treeSvg"', 'id="pChart"', 'id="lang-ar"', 'id="replay"',
                        '/api/dash/summary', '/api/dash/children']) {
    assert.ok(r.text.includes(marker), marker);
  }
  assert.ok(!/https?:\/\/cdn/i.test(r.text), 'the page must not depend on a CDN');
});

test('meta lists the years that have invoices and the real totals', async () => {
  const m = await json('/api/dash/meta');
  assert.ok(m.years.includes(2026));
  assert.deepEqual(m.buckets, ['current', '1-30', '31-60', '61-90', '90+']);
  assert.ok(m.totals.invoiced >= 3420, 'two issued invoices: 1,140 + 2,280 in currency units');
});

test('summary: invoiced minus collected is what is outstanding', async () => {
  const s = await json('/api/dash/summary?fy=2026');
  const k = s.kpis;
  assert.equal(k.invoiced, 3420);
  assert.equal(k.collected, 1710);
  assert.equal(k.outstanding, k.invoiced - k.collected);
  assert.equal(k.collected_pct, 50);
});

test('the tree level carries its growth and its own label', async () => {
  const r = await json('/api/dash/children?fy=2026&by=customer');
  assert.ok(r.rows.length, 'the tree needs a first level');
  const first = r.rows[0];
  for (const key of ['key', 'label_en', 'label_ar', 'invoiced', 'collected', 'collected_pct', 'share_pct', 'growth_pp']) {
    assert.ok(key in first, key);
  }
  assert.equal(first.collected_pct, Math.round((first.collected / first.invoiced) * 10000) / 100);
});

test('a level under one customer is smaller than the whole', async () => {
  const whole = (await json('/api/dash/children?fy=2026&by=bucket')).rows;
  const inside = (await json(`/api/dash/children?fy=2026&by=bucket&customer=${cust.id}`)).rows;
  assert.ok(inside.length, 'a customer with invoices has aging buckets');
  const sum = (rows) => rows.reduce((a, r) => a + r.invoiced, 0);
  assert.ok(sum(inside) <= sum(whole) + 0.01);
});

test('the tree refuses a dimension it cannot group by', async () => {
  assert.equal((await get('/api/dash/children?by=nope')).status, 400);
});

test('every breakdown sums to the summary it breaks down', async () => {
  const s = await json('/api/dash/summary?fy=2026');
  for (const by of ['customer', 'status', 'bucket', 'month']) {
    const rows = (await json(`/api/dash/breakdown?fy=2026&by=${by}`)).rows;
    const invoiced = rows.reduce((a, r) => a + r.invoiced, 0);
    const collected = rows.reduce((a, r) => a + r.collected, 0);
    assert.equal(Math.round(invoiced), s.kpis.invoiced, by);
    assert.equal(Math.round(collected), s.kpis.collected, by);
  }
});

test('the aging buckets cover every open invoice exactly once', async () => {
  const rows = (await json('/api/dash/breakdown?fy=2026&by=bucket')).rows;
  const s = await json('/api/dash/summary?fy=2026');
  const open = rows.reduce((a, r) => a + r.outstanding, 0);
  assert.equal(Math.round(open), s.kpis.outstanding);
});

test('an unknown dimension is a 400, not an empty list', async () => {
  assert.equal((await get('/api/dash/breakdown?by=nope')).status, 400);
});

test('the trend has one point per month with invoices', async () => {
  const rows = (await json('/api/dash/trend?fy=2026')).rows;
  assert.deepEqual(rows.map((r) => r.period), ['2026-01', '2026-04']);
  assert.equal(rows[0].collected_pct, 50);
});

test('the invoice table is ordered by balance', async () => {
  const rows = (await json('/api/dash/invoices?fy=2026')).rows;
  assert.equal(rows.length, 2);
  assert.ok(rows[0].balance >= rows[1].balance);
});

test('the Power BI export is a CSV with a BOM and the fact rows', async () => {
  const res = await fetch(t.root + '/api/dash/powerbi/fact_invoices.csv');
  const bytes = new Uint8Array(await res.arrayBuffer());
  assert.equal(res.status, 200);
  assert.deepEqual([bytes[0], bytes[1], bytes[2]], [0xef, 0xbb, 0xbf], 'the file opens with a UTF-8 BOM');
  const r = { text: new TextDecoder().decode(bytes).replace(/^\ufeff/, '') };
  assert.match(r.text, /number,customer,issue_date/);
  const lines = r.text.trim().split('\n');
  assert.equal(lines.length, 3, 'header plus two invoices');
});

test('an unknown export table is a 404', async () => {
  assert.equal((await get('/api/dash/powerbi/dim_nope.csv')).status, 404);
});
