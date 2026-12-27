// The server the browser suite drives: a real PostgreSQL (binaries from npm, in a temp directory),
// the real schema, and the real app, on its own port so it never shares a rate limit with the
// HTTP suite that ran before it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startEmbedded } from '../dist/embedded.js';
import { makePool, migrate } from '../dist/db.js';
import { makeApp } from '../dist/app.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inv-e2e-'));
const port = Number(process.env.PORT || 3117);
// A free port for the database, chosen per run: a fixed one collides with a server left behind by
// an interrupted run, and the failure then looks like a broken app rather than a busy port.
const pgPort = 56000 + Math.floor(Math.random() * 2000);
const emb = await startEmbedded({ dir: path.join(dir, 'pg'), port: pgPort, persistent: false });
const pool = makePool(emb.url);
await migrate(pool);
const server = makeApp(pool).listen(port, () => console.log(`e2e app on http://127.0.0.1:${port}`));

const stop = async () => {
  server.close();
  await pool.end();
  await emb.stop();
  fs.rmSync(dir, { recursive: true, force: true });
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
