import crypto from 'node:crypto';
import { rollbackProbe } from './demo-probe.js';
import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as svc from './service.js';
import { renderInvoicePdf } from './pdf.js';
import { requestId, securityHeaders, jsonOnly, paging, PG_ERRORS } from './hardening.js';
import { createRequire } from 'node:module';
import { installDashboard } from './dashboard.js';
import { installStatusApi } from './status-surface.js';
// Operations kit: /health, /status, /status.json and the internal error sink (see ops/kit_node.cjs).
const require = createRequire(import.meta.url);
const kit = require('../ops/kit_node.cjs');
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res))
    .then((r) => {
    if (r !== undefined)
        res.json(r);
})
    .catch(next);
const id = (req) => {
    const n = Number(req.params.id);
    if (!Number.isInteger(n) || n < 1)
        throw new svc.HttpError(400, 'Invalid id');
    return n;
};
// Keeps one public instance usable: an address can make a limited number of changes per hour.
const WRITE_LIMIT = Number(process.env.WRITE_LIMIT_PER_HOUR || 0);
const WINDOW_MS = 60 * 60 * 1000;
const recentWrites = new Map();
const writeThrottle = (req, res, next) => {
    if (!WRITE_LIMIT || !['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
        next();
        return;
    }
    const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.ip || 'unknown';
    const now = Date.now();
    const list = (recentWrites.get(ip) || []).filter((t) => now - t < WINDOW_MS);
    if (list.length >= WRITE_LIMIT) {
        const retry = Math.max(1, Math.ceil((WINDOW_MS - (now - list[0])) / 1000));
        res.setHeader('Retry-After', String(retry));
        res.status(429).json({
            error: `Too many changes from this address. Try again in ${Math.ceil(retry / 60)} min.`,
        });
        return;
    }
    list.push(now);
    if (recentWrites.size > 5000)
        recentWrites.clear();
    recentWrites.set(ip, list);
    next();
};
// Paths that exist, used to answer 405 for a wrong method instead of a misleading 404.
const KNOWN_PATHS = [
    /^\/health$/,
    /^\/customers$/,
    /^\/invoices$/,
    /^\/invoices\/\d+$/,
    /^\/invoices\/\d+\/(issue|void|payments|pdf)$/,
    /^\/reports\/aging$/,
];
export function makeApp(pool) {
    const app = express();
    app.disable('x-powered-by');
    app.set('trust proxy', 1);
    app.use(requestId);
    app.use(securityHeaders);
    app.use(express.json({ limit: '200kb' }));
    const api = express.Router();
    api.use(jsonOnly);
    // Optional shared key: set API_KEY and send it as x-api-key. Off by default for local use.
    api.use((req, res, next) => {
        if (process.env.API_KEY && req.get('x-api-key') !== process.env.API_KEY) {
            res.status(401).json({ error: 'Invalid API key' });
            return;
        }
        next();
    });
    api.use(writeThrottle);
    // Every change writes a row: who, what, when, from where, under which request id. The status page
    // points here as the proof that the audit log exists, so it has to be readable, not just written.
    api.use((req, res, next) => {
        if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
            next();
            return;
        }
        // The row has to exist by the time the caller has its answer. Writing it on 'finish' left a
        // window in which a client that read the audit log straight after a 2xx saw the previous state
        // - the flaky "one row per successful change" in CI was that window, not a missing write. So the
        // insert is awaited before the answer is flushed; a failed insert still never fails the change.
        const sendJson = res.json.bind(res);
        let handled = false;
        res.json = ((body) => {
            if (handled || res.statusCode >= 400)
                return sendJson(body);
            handled = true;
            pool
                .query('INSERT INTO audit (action, target, request_id, ip, detail) VALUES ($1,$2,$3,$4,$5)', [
                `${req.method} ${req.baseUrl}${req.path}`,
                req.originalUrl,
                req.id || null,
                req.ip || null,
                JSON.stringify({ status: res.statusCode }),
            ])
                .catch(() => { }) // never turn a logged change into a failed one
                .finally(() => sendJson(body));
            return res;
        });
        next();
    });
    api.get('/health', async (req, res) => {
        try {
            await pool.query('SELECT 1');
            res.json({ ok: true, database: true });
        }
        catch {
            res.status(503).json({ ok: false, database: false, error: 'Database unavailable' });
        }
    });
    // The audit rows carry IP addresses and request ids, so they are not public. The route answers
    // only to a caller that presents AUDIT_KEY; with no key configured it refuses to answer at all
    // rather than quietly falling back to public.
    api.get('/audit', wrap(async (req, res) => {
        const key = process.env.AUDIT_KEY;
        if (!key) {
            res
                .status(503)
                .json({ error: 'the audit log is not exposed: AUDIT_KEY is not configured on this deployment' });
            return;
        }
        const sent = req.get('x-audit-key') || '';
        if (sent.length !== key.length || !crypto.timingSafeEqual(Buffer.from(sent), Buffer.from(key))) {
            res.status(401).json({ error: 'audit log requires the x-audit-key header' });
            return;
        }
        const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200);
        const { rows } = await pool.query('SELECT id, ts, action, target, request_id, ip FROM audit ORDER BY ts DESC LIMIT $1', [limit]);
        res.setHeader('X-Total-Count', String(rows.length));
        return rows;
    }));
    api.get('/customers', wrap(async (req, res) => {
        const { limit, offset } = paging(req);
        const all = await svc.listCustomers(pool);
        res.setHeader('X-Total-Count', String(all.length));
        return limit === null ? all : all.slice(offset, offset + limit);
    }));
    api.post('/customers', wrap(async (req, res) => {
        res.status(201);
        return svc.createCustomer(pool, req.body);
    }));
    api.get('/invoices', wrap(async (req, res) => {
        const { limit, offset } = paging(req);
        const customerId = req.query.customer_id ? Number(req.query.customer_id) : undefined;
        const filters = {
            status: req.query.status || undefined,
            customer_id: customerId,
            limit,
            offset,
        };
        if (filters.customer_id !== undefined && !Number.isInteger(filters.customer_id)) {
            throw new svc.HttpError(400, 'customer_id must be a number');
        }
        if (filters.status && !['draft', 'issued', 'void'].includes(filters.status)) {
            throw new svc.HttpError(400, 'status must be draft, issued or void');
        }
        const rows = await svc.listInvoices(pool, filters, req.query.as_of);
        if (limit !== null || offset > 0) {
            res.setHeader('X-Total-Count', String(await svc.countInvoices(pool, filters)));
        }
        return rows;
    }));
    api.post('/invoices', wrap(async (req, res) => {
        res.status(201);
        return svc.createInvoice(pool, req.body);
    }));
    api.get('/invoices/:id', wrap((req) => svc.getInvoice(pool, id(req), req.query.as_of)));
    api.put('/invoices/:id', wrap((req) => svc.updateDraft(pool, id(req), req.body)));
    api.delete('/invoices/:id', wrap((req) => svc.deleteDraft(pool, id(req))));
    api.post('/invoices/:id/issue', wrap((req) => svc.issueInvoice(pool, id(req))));
    api.post('/invoices/:id/void', wrap((req) => svc.voidInvoice(pool, id(req))));
    api.post('/invoices/:id/payments', wrap(async (req, res) => {
        res.status(201);
        return svc.addPayment(pool, id(req), req.body);
    }));
    api.get('/invoices/:id/pdf', async (req, res, next) => {
        try {
            const inv = await svc.getInvoice(pool, id(req));
            if (inv.status === 'draft')
                throw new svc.HttpError(409, 'Issue the invoice before downloading the PDF');
            res.setHeader('Content-Type', 'application/pdf');
            res.setHeader('Content-Disposition', `inline; filename="${inv.number}.pdf"`);
            renderInvoicePdf(inv).pipe(res);
        }
        catch (e) {
            next(e);
        }
    });
    api.get('/reports/aging', wrap((req) => svc.agingReport(pool, req.query.as_of)));
    api.use((req, res) => {
        const p = req.path.replace(/\/$/, '') || '/';
        if (KNOWN_PATHS.some((re) => re.test(p))) {
            res
                .status(405)
                .set('Allow', 'GET, POST, PUT, PATCH, DELETE')
                .json({ error: `Method ${req.method} not allowed on ${p}` });
            return;
        }
        res.status(404).json({ error: 'Not found' });
    });
    // The operations routes go before the API router so /api/errors is not caught by its 404.
    kit.installExpress(app, {
        appName: 'VAT Invoicing',
        dbCheck: () => pool.query('SELECT 1'),
        statusFile: path.join(ROOT, 'status.json'),
        demoTxn: () => rollbackProbe(pool),
    });
    // The nine-section status page reads one payload: the CI record, the checks this request ran,
    // and the axes in docs/axes.json. /status itself is served by the operations kit above.
    installStatusApi(app, {
        appName: 'vat-invoicing',
        dbCheck: () => pool.query('SELECT 1'),
        statusFile: 'status.json',
    });
    // The analytics dashboard: its own route and its own files, after the operations kit and before
    // the SPA catch-all, so /dashboard is a real page and not the app shell.
    installDashboard(app, pool);
    // A recording is served from this project, and its absence is a JSON 404 - never the SPA page at
    // 200, which looks like a working link and shows nothing.
    app.get('/demo/video', (req, res) => {
        const video = path.join(ROOT, 'docs', 'walkthrough-video.mp4');
        if (!fs.existsSync(video)) {
            res
                .status(404)
                .json({ error: 'no recording for this project yet', expected: 'docs/walkthrough-video.mp4' });
            return;
        }
        res.setHeader('Content-Type', 'video/mp4');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        fs.createReadStream(video).pipe(res);
    });
    // Every other /demo path is not a route. Without this the SPA catch-all below answers the app
    // shell at 200 for a link that does nothing, which is how /demo and /demo/audit looked alive.
    app.use('/demo', (req, res) => {
        res.status(404).json({
            error: 'no such demo route',
            available: ['/demo/video', '/demo/limited', '/demo/forbidden', '/demo/rollback'],
        });
    });
    app.use('/api', api);
    const dist = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web', 'dist');
    if (fs.existsSync(dist)) {
        app.use('/assets', express.static(path.join(dist, 'assets'), { maxAge: '1y', immutable: true }));
        app.use(express.static(dist, { index: false, maxAge: '1h' }));
        // the page itself is never cached, so a new build is picked up on the next load
        app.get(/^\/(?!api).*/, (req, res) => res.sendFile(path.join(dist, 'index.html'), { headers: { 'Cache-Control': 'no-cache' } }));
    }
    app.use((err, req, res, _next) => {
        const requestIdValue = req.id || null;
        const e = err;
        if (e.type === 'entity.parse.failed') {
            res.status(400).json({ error: 'Invalid JSON', request_id: requestIdValue });
            return;
        }
        if (e.type === 'entity.too.large') {
            res.status(413).json({ error: 'Request body is too large', request_id: requestIdValue });
            return;
        }
        if (e.status) {
            res.status(e.status).json({ error: e.message, request_id: requestIdValue });
            return;
        }
        const mapped = PG_ERRORS[e.code ?? ''];
        if (mapped) {
            res.status(mapped[0]).json({ error: mapped[1], request_id: requestIdValue });
            return;
        }
        console.error(`[${requestIdValue}]`, err);
        res.status(500).json({ error: 'Internal error', request_id: requestIdValue });
    });
    return app;
}
