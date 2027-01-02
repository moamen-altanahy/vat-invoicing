import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makePool, migrate } from '../dist/db.js';
import { startEmbedded } from '../dist/embedded.js';
import { makeApp } from '../dist/app.js';

export async function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inv-test-'));
  const port = 55000 + Math.floor(Math.random() * 900);
  const emb = await startEmbedded({ dir: path.join(dir, 'pg'), port, persistent: false });
  const pool = makePool(emb.url);
  await migrate(pool);
  const server = makeApp(pool).listen(0);
  const root = `http://localhost:${server.address().port}`;
  const base = `${root}/api`;
  const call = async (method, url, body) => {
    // The audit route answers only to a caller that presents the key, so the tests carry it the
    // same way an operator would.
    const headers = { 'content-type': 'application/json' };
    if (process.env.AUDIT_KEY) headers['x-audit-key'] = process.env.AUDIT_KEY;
    const r = await fetch(base + url, { method, headers, body: body ? JSON.stringify(body) : undefined });
    const ct = r.headers.get('content-type') || '';
    return { status: r.status, body: ct.includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer()), ct };
  };
  // Raw call: keeps the status, headers and text, for tests about headers and limits.
  const raw = async (method, url, { body, headers } = {}) => {
    const r = await fetch(base + url, { method, headers: headers || {}, body });
    return { status: r.status, headers: r.headers, text: await r.text() };
  };
  const teardown = async () => { server.close(); await pool.end(); await emb.stop(); fs.rmSync(dir, { recursive: true, force: true }); };
  return { pool, call, raw, root, teardown };
}
