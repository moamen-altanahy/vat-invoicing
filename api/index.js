// Vercel entry point: one serverless function serves the API and the built UI.
import { makeApp } from '../dist/app.js';
import { makePool, migrate } from '../dist/db.js';

const g = globalThis;
if (!g.__invoicingPool) {
  g.__invoicingPool = makePool(process.env.DATABASE_URL, { max: 3 });
  g.__invoicingReady = migrate(g.__invoicingPool);
}
const app = g.__invoicingApp || (g.__invoicingApp = makeApp(g.__invoicingPool));

export default async function handler(req, res) {
  try {
    await g.__invoicingReady;
  } catch (e) {
    // a sleeping database can fail the first migration attempt; try once more before answering
    g.__invoicingReady = migrate(g.__invoicingPool);
    await g.__invoicingReady;
  }
  return app(req, res);
}
