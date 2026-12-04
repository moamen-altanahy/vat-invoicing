import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makePool, migrate } from '../src/db.js';
import { startEmbedded } from '../src/embedded.js';
import { makeApp } from '../src/app.js';

export async function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inv-test-'));
  const port = 55000 + Math.floor(Math.random() * 900);
  const emb = await startEmbedded({ dir: path.join(dir, 'pg'), port, persistent: false });
  const pool = makePool(emb.url);
  await migrate(pool);
  const server = makeApp(pool).listen(0);
  const base = `http://localhost:${server.address().port}/api`;
  const call = async (method, url, body) => {
    const r = await fetch(base + url, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    const ct = r.headers.get('content-type') || '';
    return { status: r.status, body: ct.includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer()), ct };
  };
  const teardown = async () => { server.close(); await pool.end(); await emb.stop(); fs.rmSync(dir, { recursive: true, force: true }); };
  return { pool, call, teardown };
}
