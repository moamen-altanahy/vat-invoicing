// The operations surface the production standard requires: health, status, the generated
// numbers file and the internal error sink. These are the endpoints a monitor calls.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './helpers.js';

let t;
before(async () => { t = await setup(); });
after(() => t.teardown());

const get = (path, headers) => fetch(t.root + path, { headers: headers || {} });
const json = async (path, headers) => {
  const r = await get(path, headers);
  return { status: r.status, headers: r.headers, body: await r.json().catch(() => null), text: '' };
};

test('health answers 200 without a login and names its dependency', async () => {
  const r = await json('/health');
  assert.equal(r.status, 200);
  assert.equal(r.body.status, 'ok');
  assert.equal(r.body.checks.db.ok, true);
  assert.ok(r.body.uptimeSeconds >= 0);
});

test('health reports a request id back to the caller', async () => {
  const r = await get('/health', { 'x-request-id': 'ops-trace-1234' });
  assert.equal(r.headers.get('x-request-id'), 'ops-trace-1234');
  assert.ok(Number(r.headers.get('x-response-time-ms')) >= 0);
});

test('status.json is served as JSON, even before CI writes it', async () => {
  const r = await get('/status.json');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type') || '', /application\/json/);
  const body = await r.json();
  assert.ok('generated' in body);
});

test('the status page is served with its nine sections and reads /api/status', async () => {
  const r = await get('/status');
  assert.equal(r.status, 200);
  const html = await r.text();
  assert.match(html, /vat-invoicing . Status|vat-invoicing \u00b7 Status/);
  assert.equal((html.match(/box\.appendChild\(section\(/g) || []).length, 9);
  assert.match(html, /\/api\/status/);
});

test('the status payload carries what each of the nine sections needs', async () => {
  const r = await json('/api/status');
  assert.equal(r.status, 200);
  assert.equal(r.body.live.status, 'ok');
  assert.equal(r.body.live.checks.db.ok, true);
  assert.ok(r.body.ci.tests.total > 0);
  assert.ok(r.body.ci.coverage.lines > 0);
  // every one of the nine sections reads its value from an axis; a missing axis is a Pending row
  for (const axis of ['real_data', 'staging', 'security', 'monitoring', 'docs', 'seed_data', 'demo_video']) {
    assert.ok(r.body.axes[axis], `the payload is missing the ${axis} axis`);
    assert.equal(r.body.axes[axis].status, 'verified', `the ${axis} axis is not verified`);
  }
  assert.equal(r.body.axes.demo_video.url, '/demo/video');
  assert.ok(r.body.axes.staging.url, 'the staging axis must name the host it checked');
});

test('the error sink stores a report and refuses an empty one', async () => {
  const ok = await fetch(t.root + '/api/errors', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ message: 'unit test error', stack: 'at test', url: 'http://x/' }),
  });
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).stored, true);

  const empty = await fetch(t.root + '/api/errors', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({}),
  });
  assert.equal(empty.status, 400);

  const summary = await json('/api/errors/summary');
  assert.equal(summary.status, 200);
  assert.ok(summary.body.count >= 1);
});

test('the operations routes are not shadowed by the page fallback', async () => {
  for (const path of ['/health', '/status.json']) {
    const r = await get(path);
    assert.equal(r.status, 200, path);
    assert.doesNotMatch(r.headers.get('content-type') || '', /text\/html/, path);
  }
  // /status is HTML on purpose, but it must be the status page, not the app's own page.
  const page = await get('/status');
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Nine sections, one per production item/);
});
