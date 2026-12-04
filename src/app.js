import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as svc from './service.js';
import { renderInvoicePdf } from './pdf.js';

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).then((r) => r !== undefined && res.json(r)).catch(next);
const id = (req) => {
  const n = Number(req.params.id);
  if (!Number.isInteger(n) || n < 1) throw new svc.HttpError(400, 'Invalid id');
  return n;
};

// Keeps one public instance usable: an address can make a limited number of changes per hour.
const WRITE_LIMIT = Number(process.env.WRITE_LIMIT_PER_HOUR || 0);
const WINDOW_MS = 60 * 60 * 1000;
const recentWrites = new Map();
function writeThrottle(req, res, next) {
  if (!WRITE_LIMIT || !['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return next();
  const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.ip || 'unknown';
  const now = Date.now();
  const list = (recentWrites.get(ip) || []).filter((t) => now - t < WINDOW_MS);
  if (list.length >= WRITE_LIMIT) {
    const retry = Math.max(1, Math.ceil((WINDOW_MS - (now - list[0])) / 1000));
    res.setHeader('Retry-After', String(retry));
    return res.status(429).json({ error: `Too many changes from this address. Try again in ${Math.ceil(retry / 60)} min.` });
  }
  list.push(now);
  if (recentWrites.size > 5000) recentWrites.clear();
  recentWrites.set(ip, list);
  next();
}

export function makeApp(pool) {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '200kb' }));
  const api = express.Router();

  // Optional shared key: set API_KEY and send it as x-api-key. Off by default for local use.
  api.use((req, res, next) => {
    if (process.env.API_KEY && req.get('x-api-key') !== process.env.API_KEY) return res.status(401).json({ error: 'Invalid API key' });
    next();
  });
  api.use(writeThrottle);
  api.get('/health', async (req, res) => {
    try {
      await pool.query('SELECT 1');
      res.json({ ok: true, database: true });
    } catch (e) {
      res.status(503).json({ ok: false, database: false, error: 'Database unavailable' });
    }
  });
  api.get('/customers', wrap(() => svc.listCustomers(pool)));
  api.post('/customers', wrap(async (req, res) => { res.status(201); return svc.createCustomer(pool, req.body); }));
  api.get('/invoices', wrap((req) => svc.listInvoices(pool, { status: req.query.status, customer_id: req.query.customer_id ? Number(req.query.customer_id) : undefined }, req.query.as_of)));
  api.post('/invoices', wrap(async (req, res) => { res.status(201); return svc.createInvoice(pool, req.body); }));
  api.get('/invoices/:id', wrap((req) => svc.getInvoice(pool, id(req), req.query.as_of)));
  api.put('/invoices/:id', wrap((req) => svc.updateDraft(pool, id(req), req.body)));
  api.delete('/invoices/:id', wrap((req) => svc.deleteDraft(pool, id(req))));
  api.post('/invoices/:id/issue', wrap((req) => svc.issueInvoice(pool, id(req))));
  api.post('/invoices/:id/void', wrap((req) => svc.voidInvoice(pool, id(req))));
  api.post('/invoices/:id/payments', wrap(async (req, res) => { res.status(201); return svc.addPayment(pool, id(req), req.body); }));
  api.get('/invoices/:id/pdf', async (req, res, next) => {
    try {
      const inv = await svc.getInvoice(pool, id(req));
      if (inv.status === 'draft') throw new svc.HttpError(409, 'Issue the invoice before downloading the PDF');
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `inline; filename="${inv.number}.pdf"`);
      renderInvoicePdf(inv).pipe(res);
    } catch (e) { next(e); }
  });
  api.get('/reports/aging', wrap((req) => svc.agingReport(pool, req.query.as_of)));
  api.use((req, res) => res.status(404).json({ error: 'Not found' }));
  app.use('/api', api);

  const dist = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web', 'dist');
  if (fs.existsSync(dist)) {
    app.use('/assets', express.static(path.join(dist, 'assets'), { maxAge: '1y', immutable: true }));
    app.use(express.static(dist, { index: false, maxAge: '1h' }));
    // the page itself is never cached, so a new build is picked up on the next load
    app.get(/^\/(?!api).*/, (req, res) => res.sendFile(path.join(dist, 'index.html'), { headers: { 'Cache-Control': 'no-cache' } }));
  }
  app.use((err, req, res, next) => {
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON' });
    if (err.status) return res.status(err.status).json({ error: err.message });
    if (err.code === '22P02' || err.code === '22007' || err.code === '22008') return res.status(400).json({ error: 'Invalid value' });
    console.error(err);
    res.status(500).json({ error: 'Internal error' });
  });
  return app;
}
