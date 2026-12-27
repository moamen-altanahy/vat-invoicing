import { makePool, migrate } from './db.js';
import { makeApp } from './app.js';
import { startEmbedded } from './embedded.js';
import type { EmbeddedHandle } from './embedded.js';

const port = Number(process.env.PORT || 3000);
let url = process.env.DATABASE_URL;
let embedded: EmbeddedHandle | undefined;
if (!url) {
  console.log('DATABASE_URL not set: starting a local embedded PostgreSQL in ./.pgdata');
  embedded = await startEmbedded();
  url = embedded.url;
}
const pool = makePool(url);
await migrate(pool);
const server = makeApp(pool).listen(port, () => console.log(`Invoicing app on http://localhost:${port}`));
const shutdown = async (): Promise<void> => {
  server.close();
  await pool.end();
  if (embedded) await embedded.stop();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
// A rejected promise used to take the process down silently; log it and keep serving.
process.on('unhandledRejection', (e) => console.error('unhandled rejection:', e));
process.on('uncaughtException', (e) => console.error('uncaught exception:', e));
