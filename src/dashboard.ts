/**
 * The capital-style analytics dashboard for this app: invoices, collections and aging.
 *
 * It adds its own routes and its own page and touches nothing the app already serves:
 *   GET /dashboard            the page (English by default, Arabic behind the switch)
 *   GET /api/dash/meta        years, quarters, customers, statuses, aging buckets, source note
 *   GET /api/dash/summary     invoiced, collected, outstanding, VAT, invoice count for the slice
 *   GET /api/dash/breakdown   the same, grouped by customer, status, bucket or month
 *   GET /api/dash/trend       one point per month, for the profile columns
 *   GET /api/dash/invoices    the invoices behind the slice, largest balance first
 *   GET /api/dash/powerbi/:table.csv  star-schema export for Power BI Desktop
 *
 * Every figure is a SQL aggregate over invoices, invoice_items and payments. Money is stored in
 * piasters (cents) and converted only for display, so no aggregate drifts.
 */
import type { App, Req, Res } from 'express';
import type { Pool } from './db.js';

const BUCKETS = ['current', '1-30', '31-60', '61-90', '90+'] as const;
type Bucket = (typeof BUCKETS)[number];

const BUCKET_AR: Record<string, string> = {
  current: 'غير مستحقة',
  '1-30': '١-٣٠ يومًا',
  '31-60': '٣١-٦٠ يومًا',
  '61-90': '٦١-٩٠ يومًا',
  '90+': 'أكثر من ٩٠ يومًا',
};

const STATUS_AR: Record<string, string> = { issued: 'صادرة', draft: 'مسودة', void: 'ملغاة' };

type Filters = { year?: number; quarter?: number; customer?: number; status?: string; bucket?: string; month?: string };

function where(f: Filters, params: unknown[]): string {
  const clauses: string[] = [];
  if (f.year) {
    params.push(f.year);
    clauses.push(`EXTRACT(YEAR FROM i.issue_date) = $${params.length}`);
  }
  if (f.quarter) {
    params.push(f.quarter);
    clauses.push(`EXTRACT(QUARTER FROM i.issue_date) = $${params.length}`);
  }
  if (f.customer) {
    params.push(f.customer);
    clauses.push(`i.customer_id = $${params.length}`);
  }
  if (f.status) {
    params.push(f.status);
    clauses.push(`i.status = $${params.length}`);
  }
  if (f.bucket) {
    params.push(f.bucket);
    clauses.push(`i.bucket = $${params.length}`);
  }
  if (f.month) {
    params.push(f.month);
    clauses.push(`to_char(i.issue_date, 'YYYY-MM') = $${params.length}`);
  }
  return clauses.length ? ' AND ' + clauses.join(' AND ') : '';
}

/** One row per invoice with what has been paid against it and which aging bucket it falls in. */
const BASE = `
  WITH paid AS (
    SELECT invoice_id, SUM(amount_cents) AS paid_cents, MAX(paid_date) AS last_paid
    FROM payments GROUP BY invoice_id
  ), base AS (
    SELECT i.id, i.number, i.status, i.issue_date, i.due_date, i.total_cents, i.vat_cents, i.subtotal_cents,
           i.customer_id, c.name AS customer_name,
           COALESCE(p.paid_cents, 0) AS paid_cents,
           (i.total_cents - COALESCE(p.paid_cents, 0)) AS balance_cents,
           p.last_paid,
           CASE
             WHEN (i.total_cents - COALESCE(p.paid_cents, 0)) <= 0 THEN 'paid'
             WHEN i.due_date >= CURRENT_DATE THEN 'current'
             WHEN CURRENT_DATE - i.due_date <= 30 THEN '1-30'
             WHEN CURRENT_DATE - i.due_date <= 60 THEN '31-60'
             WHEN CURRENT_DATE - i.due_date <= 90 THEN '61-90'
             ELSE '90+'
           END AS bucket
    FROM invoices i
    JOIN customers c ON c.id = i.customer_id
    LEFT JOIN paid p ON p.invoice_id = i.id
  )
`;

const money = (cents: number) => Math.round((Number(cents) || 0)) / 100;

export function installDashboard(app: App, pool: Pool): void {
  const q = (sql: string, params: unknown[] = []) => pool.query(sql, params).then((r) => r.rows);

  const filtersOf = (req: Req): Filters => {
    const num = (v: unknown) => (v && Number.isFinite(Number(v)) ? Number(v) : undefined);
    return {
      year: num(req.query.fy),
      quarter: num(req.query.q),
      customer: num(req.query.customer),
      status: typeof req.query.status === 'string' && req.query.status ? req.query.status : undefined,
      bucket: typeof req.query.bucket === 'string' && req.query.bucket ? req.query.bucket : undefined,
      month: typeof req.query.month === 'string' && req.query.month ? req.query.month : undefined,
    };
  };

  app.get('/api/dash/meta', async (req: Req, res: Res) => {
    const years = await q(`SELECT DISTINCT EXTRACT(YEAR FROM issue_date)::int AS y FROM invoices ORDER BY 1 DESC`);
    const customers = await q(`SELECT id, name FROM customers ORDER BY name`);
    const totals = await q(`${BASE} SELECT COUNT(*)::int AS invoices, SUM(total_cents)::bigint AS invoiced,
      SUM(paid_cents)::bigint AS collected, SUM(balance_cents)::bigint AS outstanding FROM base WHERE status = 'issued'`);
    const latest = await q(`SELECT MAX(issue_date)::text AS last_date FROM invoices`);
    res.json({
      source: {
        name: 'Invoices issued by this app, with 14% VAT and partial payments',
        id: 'vat-invoicing',
        rows: Number(totals[0]?.invoices || 0),
        last_invoice_date: latest[0]?.last_date || null,
      },
      years: years.map((r) => r.y),
      quarters: [1, 2, 3, 4],
      customers,
      statuses: ['issued', 'draft', 'void'],
      buckets: BUCKETS,
      totals: {
        invoiced: money(totals[0]?.invoiced),
        collected: money(totals[0]?.collected),
        outstanding: money(totals[0]?.outstanding),
        invoices: Number(totals[0]?.invoices || 0),
      },
    });
  });

  app.get('/api/dash/summary', async (req: Req, res: Res) => {
    const f = filtersOf(req);
    const params: unknown[] = [];
    const w = where(f, params);
    const rows = await q(
      `${BASE} SELECT COUNT(*)::int AS invoices, COALESCE(SUM(total_cents),0)::bigint AS invoiced,
        COALESCE(SUM(paid_cents),0)::bigint AS collected, COALESCE(SUM(balance_cents),0)::bigint AS outstanding,
        COALESCE(SUM(vat_cents),0)::bigint AS vat,
        COALESCE(SUM(CASE WHEN bucket <> 'paid' AND bucket <> 'current' THEN balance_cents ELSE 0 END),0)::bigint AS overdue
       FROM base i WHERE i.status = 'issued'${w}`,
      params,
    );
    const r = rows[0] || {};
    const invoiced = money(r.invoiced);
    const collected = money(r.collected);
    res.json({
      filters: f,
      kpis: {
        invoices: Number(r.invoices || 0),
        invoiced,
        collected,
        outstanding: money(r.outstanding),
        vat: money(r.vat),
        overdue: money(r.overdue),
        collected_pct: invoiced ? Math.round((collected / invoiced) * 10000) / 100 : 0,
      },
    });
  });

  app.get('/api/dash/breakdown', async (req: Req, res: Res) => {
    const f = filtersOf(req);
    const by = String(req.query.by || 'customer');
    const limit = Math.min(Math.max(Number(req.query.limit) || 9, 1), 50);
    const params: unknown[] = [];
    const w = where(f, params);
    const column: Record<string, string> = {
      customer: 'i.customer_id',
      status: 'i.status',
      bucket: 'i.bucket',
      month: `to_char(i.issue_date, 'YYYY-MM')`,
    };
    if (!column[by]) {
      res.status(400).json({ error: 'by must be customer, status, bucket or month' });
      return;
    }
    const label: Record<string, string> = {
      customer: 'i.customer_name',
      status: 'i.status',
      bucket: 'i.bucket',
      month: `to_char(i.issue_date, 'YYYY-MM')`,
    };
    const rows = await q(
      `${BASE} SELECT ${column[by]} AS key, ${label[by]} AS label,
        COUNT(*)::int AS invoices, COALESCE(SUM(total_cents),0)::bigint AS invoiced,
        COALESCE(SUM(paid_cents),0)::bigint AS collected, COALESCE(SUM(balance_cents),0)::bigint AS outstanding
       FROM base i WHERE i.status = 'issued'${w}
       GROUP BY 1, 2 ORDER BY SUM(total_cents) DESC`,
      params,
    );
    const total = rows.reduce((a, b) => a + Number(b.invoiced), 0);
    const out = rows.slice(0, limit).map((r) => {
      const invoiced = money(r.invoiced);
      const collected = money(r.collected);
      return {
        key: String(r.key),
        label_en: String(r.label),
        label_ar: by === 'bucket' ? BUCKET_AR[String(r.label)] || String(r.label) : by === 'status' ? STATUS_AR[String(r.label)] || String(r.label) : String(r.label),
        invoices: Number(r.invoices),
        invoiced,
        collected,
        outstanding: money(r.outstanding),
        collected_pct: invoiced ? Math.round((collected / invoiced) * 10000) / 100 : 0,
        share_pct: total ? Math.round((Number(r.invoiced) / total) * 10000) / 100 : 0,
      };
    });
    res.json({ by, rows: out });
  });

  app.get('/api/dash/children', async (req: Req, res: Res) => {
    const f = filtersOf(req);
    const by = String(req.query.by || 'customer');
    const limit = Math.min(Math.max(Number(req.query.limit) || 8, 1), 60);
    const column: Record<string, string> = {
      customer: 'i.customer_id',
      status: 'i.status',
      bucket: 'i.bucket',
      month: `to_char(i.issue_date, 'YYYY-MM')`,
    };
    const label: Record<string, string> = {
      customer: 'i.customer_name',
      status: 'i.status',
      bucket: 'i.bucket',
      month: `to_char(i.issue_date, 'YYYY-MM')`,
    };
    if (!column[by]) {
      res.status(400).json({ error: 'by must be customer, bucket, month or status' });
      return;
    }
    const params: unknown[] = [];
    const w = where(f, params);
    const rows = await q(
      `${BASE} SELECT ${column[by]} AS key, ${label[by]} AS label, COUNT(*)::int AS invoices,
        COALESCE(SUM(total_cents),0)::bigint AS invoiced, COALESCE(SUM(paid_cents),0)::bigint AS collected,
        COALESCE(SUM(balance_cents),0)::bigint AS outstanding
       FROM base i WHERE i.status = 'issued'${w}
       GROUP BY 1, 2 ORDER BY SUM(total_cents) DESC`,
      params,
    );
    const total = rows.reduce((a, b) => a + Number(b.invoiced), 0);
    // growth: the same grouping one month earlier, so the number means something
    const lastParams: unknown[] = [];
    const lastWhere = where(f, lastParams);
    const lastMonth = await q(
      `${BASE} SELECT to_char(MAX(i.issue_date), 'YYYY-MM') AS m FROM base i WHERE i.status = 'issued'${lastWhere}`,
      lastParams,
    );
    const previous: Record<string, number> = {};
    const m = lastMonth[0]?.m;
    if (m) {
      const [yy, mm] = m.split('-').map(Number);
      const before = new Date(Date.UTC(yy, mm - 2, 1));
      const prevMonth = `${before.getUTCFullYear()}-${String(before.getUTCMonth() + 1).padStart(2, '0')}`;
      const p2: unknown[] = [];
      const w2 = where({ ...f, month: prevMonth }, p2);
      const prevRows = await q(
        `${BASE} SELECT ${column[by]} AS key, COALESCE(SUM(total_cents),0)::bigint AS invoiced,
          COALESCE(SUM(paid_cents),0)::bigint AS collected
         FROM base i WHERE i.status = 'issued'${w2} GROUP BY 1`,
        p2,
      );
      prevRows.forEach((r) => {
        const inv = money(r.invoiced);
        previous[String(r.key)] = inv ? Math.round((money(r.collected) / inv) * 10000) / 100 : 0;
      });
    }
    const out = rows.slice(0, limit).map((r) => {
      const invoiced = money(r.invoiced);
      const collected = money(r.collected);
      const key = String(r.key);
      const pct = invoiced ? Math.round((collected / invoiced) * 10000) / 100 : 0;
      const prev = previous[key];
      return {
        key,
        label_en: String(r.label),
        label_ar: by === 'bucket' ? BUCKET_AR[String(r.label)] || String(r.label)
          : by === 'status' ? STATUS_AR[String(r.label)] || String(r.label) : String(r.label),
        invoices: Number(r.invoices),
        invoiced,
        collected,
        outstanding: money(r.outstanding),
        collected_pct: pct,
        share_pct: total ? Math.round((Number(r.invoiced) / total) * 10000) / 100 : 0,
        prev_collected_pct: prev === undefined ? null : prev,
        growth_pp: prev === undefined ? null : Math.round((pct - prev) * 100) / 100,
      };
    });
    res.json({ by, rows: out });
  });

  app.get('/api/dash/trend', async (req: Req, res: Res) => {
    const f = filtersOf(req);
    const params: unknown[] = [];
    const w = where(f, params);
    const rows = await q(
      `${BASE} SELECT to_char(i.issue_date, 'YYYY-MM') AS period,
        COALESCE(SUM(total_cents),0)::bigint AS invoiced, COALESCE(SUM(paid_cents),0)::bigint AS collected
       FROM base i WHERE i.status = 'issued'${w} GROUP BY 1 ORDER BY 1`,
      params,
    );
    res.json({
      rows: rows.map((r) => {
        const invoiced = money(r.invoiced);
        const collected = money(r.collected);
        return {
          period: r.period,
          invoiced,
          collected,
          collected_pct: invoiced ? Math.round((collected / invoiced) * 10000) / 100 : 0,
        };
      }),
    });
  });

  app.get('/api/dash/invoices', async (req: Req, res: Res) => {
    const f = filtersOf(req);
    const params: unknown[] = [];
    const w = where(f, params);
    const limit = Math.min(Math.max(Number(req.query.limit) || 20, 1), 200);
    params.push(limit);
    const rows = await q(
      `${BASE} SELECT i.number, i.customer_name, i.issue_date::text, i.due_date::text, i.status, i.bucket,
        i.total_cents, i.paid_cents, i.balance_cents
       FROM base i WHERE i.status = 'issued'${w}
       ORDER BY i.balance_cents DESC, i.due_date ASC LIMIT $${params.length}`,
      params,
    );
    res.json({
      rows: rows.map((r) => ({
        number: r.number,
        customer: r.customer_name,
        issue_date: r.issue_date,
        due_date: r.due_date,
        bucket: r.bucket,
        total: money(r.total_cents),
        paid: money(r.paid_cents),
        balance: money(r.balance_cents),
      })),
    });
  });

  // The Power BI export: one fact, three dimensions, built from the same query the page reads.
  app.get('/api/dash/powerbi/:table.csv', async (req: Req, res: Res) => {
    const table = String(req.params.table);
    let header: string[] = [];
    let rows: unknown[][] = [];
    if (table === 'fact_invoices') {
      const r = await q(
        `${BASE} SELECT i.number, i.customer_name, i.issue_date::text, i.due_date::text, i.status, i.bucket,
          i.subtotal_cents, i.vat_cents, i.total_cents, i.paid_cents, i.balance_cents FROM base i ORDER BY i.issue_date`,
      );
      header = ['number', 'customer', 'issue_date', 'due_date', 'status', 'bucket', 'subtotal', 'vat', 'total', 'paid', 'balance'];
      rows = r.map((x) => [x.number, x.customer_name, x.issue_date, x.due_date, x.status, x.bucket,
        money(x.subtotal_cents), money(x.vat_cents), money(x.total_cents), money(x.paid_cents), money(x.balance_cents)]);
    } else if (table === 'dim_customer') {
      const r = await q(`SELECT id, name, payment_terms_days FROM customers ORDER BY id`);
      header = ['customer_id', 'name', 'payment_terms_days'];
      rows = r.map((x) => [x.id, x.name, x.payment_terms_days]);
    } else if (table === 'dim_date') {
      const r = await q(`SELECT DISTINCT to_char(issue_date,'YYYY-MM') AS period, EXTRACT(YEAR FROM issue_date)::int AS year,
        EXTRACT(QUARTER FROM issue_date)::int AS quarter FROM invoices ORDER BY 1`);
      header = ['period', 'year', 'quarter'];
      rows = r.map((x) => [x.period, x.year, x.quarter]);
    } else if (table === 'dim_bucket') {
      header = ['bucket', 'bucket_ar'];
      rows = BUCKETS.map((b) => [b, BUCKET_AR[b]]);
    } else {
      res.status(404).json({ error: 'unknown table; try fact_invoices, dim_customer, dim_date or dim_bucket' });
      return;
    }
    const csv = [header, ...rows]
      .map((row) => row.map((c) => {
        const s = c === null || c === undefined ? '' : String(c);
        return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
      }).join(','))
      .join('\n');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${table}.csv"`);
    res.send('\ufeff' + csv);
  });

  app.get('/dashboard', (_req: Req, res: Res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    res.send(PAGE);
  });
}

// The page is the same design as the capital dashboard: segmented ring, status sentence, KPI tree,
// profile panel, primary tabs. It is inline so the deployment needs no build step for it.
export const PAGE = String.raw`<!doctype html>
<html lang="en" dir="ltr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Invoicing and collections dashboard</title>
<style>
  :root{--bg:#04100c;--panel:#0a1a15;--line:#1a3a2e;--ink:#eaf2ee;--muted:#8ba79d;--dim:#5f7c72;
        --gold:#e8b978;--gold2:#f5dcb0;--orange:#e07a3c;--teal:#2f9e8f;--red:#e2725b}
  *{box-sizing:border-box}
  body{margin:0;background:radial-gradient(900px 520px at 12% 8%,rgba(47,158,143,.16),transparent 62%),radial-gradient(800px 500px at 92% 90%,rgba(224,122,60,.10),transparent 60%),var(--bg);
       color:var(--ink);font-family:"Segoe UI",Tahoma,system-ui,sans-serif;font-variant-numeric:tabular-nums;min-height:100vh}
  .app{max-width:1360px;margin:0 auto;padding:20px 22px 30px}
  header{display:flex;gap:18px;align-items:center;justify-content:space-between;flex-wrap:wrap;margin-bottom:6px}
  .brand{display:flex;gap:16px;align-items:center}
  .mark{font-weight:800;letter-spacing:.12em;font-size:17px;line-height:1;border-right:1px solid rgba(232,185,120,.25);padding-right:16px}
  .mark b{display:block;color:var(--gold)}
  .crumb{font-size:11.5px;color:var(--muted)}
  .status{font-size:19px;font-weight:700}
  .status b{color:var(--gold);unicode-bidi:isolate}
  .tools{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
  .pills{display:inline-flex;background:rgba(10,26,21,.85);border:1px solid var(--line);border-radius:999px;padding:3px;gap:2px}
  .pills button{background:transparent;border:0;color:var(--muted);font:inherit;font-size:12px;padding:5px 11px;border-radius:999px;cursor:pointer}
  .pills button.on{background:linear-gradient(180deg,var(--gold2),var(--gold));color:#1b1305;font-weight:700}
  .lang{display:inline-flex;border:1px solid var(--line);border-radius:999px;overflow:hidden}
  .lang button{background:transparent;border:0;color:var(--muted);font:inherit;font-size:12px;padding:7px 12px;cursor:pointer}
  .lang button.on{background:rgba(232,185,120,.16);color:var(--gold2);font-weight:600}
  nav{display:flex;gap:6px;margin:14px 0 12px;flex-wrap:wrap}
  nav button{background:transparent;border:1px solid transparent;color:var(--muted);font:inherit;font-size:13px;padding:6px 14px;border-radius:999px;cursor:pointer}
  nav button.on{background:linear-gradient(180deg,var(--gold2),var(--gold));color:#1b1305;font-weight:700}
  .grid{display:grid;gap:16px}
  @media(min-width:1080px){.grid{grid-template-columns:minmax(300px,.92fr) minmax(330px,1.15fr) minmax(300px,.95fr);align-items:start}}
  .card{background:linear-gradient(180deg,rgba(13,33,25,.92),rgba(10,26,21,.92));border:1px solid var(--line);border-radius:16px;padding:16px}
  .gauge{position:relative;width:100%;max-width:360px;aspect-ratio:1/1;margin:0 auto}
  .gauge svg{width:100%;height:100%}
  .gc{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center}
  .gval{font-size:44px;font-weight:800;letter-spacing:-1.6px}
  .gof{font-size:12px;color:var(--muted);margin-top:6px}
  .gfoot{text-align:center;margin-top:4px}
  .gfoot .a{font-size:20px;font-weight:800}
  .gfoot .c{font-size:11.5px;color:var(--muted);margin-top:3px}
  .tree{display:flex;flex-direction:column;gap:9px}
  .node{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:4px 10px;text-align:start;background:linear-gradient(180deg,rgba(16,40,31,.92),rgba(11,28,22,.92));
        border:1px solid var(--line);border-radius:12px;padding:8px 12px;cursor:pointer;color:inherit;font:inherit}
  .node:hover{border-color:rgba(232,185,120,.4)}
  .node.sel{border-color:rgba(232,185,120,.75);box-shadow:0 0 0 1px rgba(232,185,120,.25)}
  .node .l{font-size:11.5px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .node .p{font-size:11px;text-align:end;unicode-bidi:isolate}
  .node .v{font-size:17px;font-weight:700;unicode-bidi:isolate}
  .node .b{grid-column:1/3;height:4px;border-radius:4px;background:rgba(95,124,114,.25);overflow:hidden;margin-top:4px}
  .node .b i{display:block;height:100%;background:linear-gradient(90deg,var(--orange),var(--gold));width:0;transition:width .8s}
  .profile{display:flex;flex-direction:column;gap:10px}
  @media(min-width:1080px){.profile{align-self:stretch}}
  .pc{font-size:11px;color:var(--dim)}
  .pt{font-size:15px;font-weight:700;margin:0}
  .pb{display:flex;align-items:baseline;gap:10px}
  .pb .v{font-size:38px;font-weight:800;letter-spacing:-1.4px}
  .pb .u{font-size:11.5px;color:var(--muted)}
  .pn{display:grid;grid-template-columns:1fr 1fr;gap:8px 10px}
  .pn b{font-size:15px;display:block;unicode-bidi:isolate}
  .pn span{font-size:10.5px;color:var(--dim)}
  .ph{display:flex;justify-content:space-between;font-size:10.5px;color:var(--dim)}
  svg.chart{width:100%;height:150px;display:block}
  .ptop{margin-top:auto;border-top:1px solid rgba(26,58,46,.9);padding-top:10px;display:flex;flex-direction:column;gap:6px}
  .ptop h3{margin:0;font-size:10.5px;letter-spacing:.5px;color:var(--dim);text-transform:uppercase}
  .ptop div{display:flex;justify-content:space-between;font-size:11.5px;color:var(--muted)}
  .ptop b{color:var(--ink);unicode-bidi:isolate}
  table{width:100%;border-collapse:collapse;font-size:12px;margin-top:14px}
  th,td{padding:8px 10px;text-align:start;border-bottom:1px solid rgba(26,58,46,.8);white-space:nowrap}
  th{color:var(--dim);font-size:10.5px;text-transform:uppercase;letter-spacing:.4px}
  td.n{text-align:end;unicode-bidi:isolate}
  footer{display:flex;justify-content:space-between;gap:14px;flex-wrap:wrap;margin-top:20px;font-size:11px;color:var(--dim)}
  footer a{color:var(--muted);text-decoration:none;border-bottom:1px dotted var(--line)}
  .empty{padding:18px;text-align:center;color:var(--dim);font-size:12px}
  .treecard{align-self:start;max-height:560px;overflow:auto;overscroll-behavior:contain}
  @media(max-width:1079px){.treecard{max-height:none}}
  .treehead{display:flex;justify-content:space-between;align-items:center;font-size:10.5px;color:var(--dim);margin-bottom:6px;gap:10px}
  .treehead .dotBest,.treehead .dotWorst{display:inline-block;width:7px;height:7px;border-radius:50%;margin-inline-end:3px}
  .dotBest{background:#eccf75}
  .dotWorst{background:#f47c2d}
  .treesvg{display:block;width:100%;overflow:visible;transition:opacity .25s}
  .treesvg.skel{opacity:.35}
  .trow{cursor:pointer;transition:opacity .45s ease,transform .45s ease}
  .tnode{fill:#0b2621;stroke:rgba(120,150,138,.20);stroke-width:1;transition:fill .2s,stroke .2s}
  .trow:hover .tnode{fill:#103430;stroke:rgba(232,185,120,.45)}
  .tnode.sel{fill:#123a33;stroke:rgba(244,124,45,.9)}
  .tnode.over{stroke:rgba(244,124,45,.45)}
  .tlab{fill:#eaf3ee;font-size:12.5px;pointer-events:none}
  .tpct{fill:#eccf75;font-size:13px;font-weight:700;pointer-events:none}
  .tsub,.tval{fill:#8ba79d;font-size:10.5px;pointer-events:none}
  .tconn{stroke:rgba(139,167,157,.5);stroke-width:1;fill:none}
  .tcaret{fill:#8ba79d;pointer-events:none}
  .pnote{margin:0;font-size:11px;line-height:1.5;color:var(--muted)}
  .search{display:flex;align-items:center;gap:7px;background:rgba(10,26,21,.85);border:1px solid var(--line);border-radius:999px;padding:6px 12px;min-width:120px;max-width:150px}
  .search input{background:transparent;border:0;color:var(--ink);font:inherit;font-size:12.5px;width:100%;outline:none}
  .search input::placeholder{color:var(--dim)}
  .btn{background:rgba(10,26,21,.85);border:1px solid var(--line);color:var(--muted);border-radius:999px;padding:6px 12px;font:inherit;font-size:12px;cursor:pointer}
  .btn:hover{border-color:rgba(232,185,120,.5);color:var(--ink)}
</style>
</head>
<body>
<div class="app">
  <header>
    <div class="brand">
      <div class="mark">VAT<b>INVOICES</b></div>
      <div>
        <div class="crumb" id="crumb">Invoices · collections · aging</div>
        <div class="status" id="statusLine">Loading…</div>
      </div>
    </div>
    <div class="tools">
      <div class="pills" id="fyPills"></div>
      <div class="pills" id="qPills"></div>
      <label class="search"><input id="q" type="search" autocomplete="off" placeholder="Search the tree"><span aria-hidden="true">⌕</span></label>
      <button class="btn" id="replay" type="button">Replay</button>
      <button class="btn" id="reset" type="button">Reset</button>
      <div class="lang"><button id="lang-en" class="on">English</button><button id="lang-ar">عربي</button></div>
    </div>
  </header>
  <nav id="tabs">
    <button data-tab="customer" class="on">Customer</button>
    <button data-tab="status">Status</button>
    <button data-tab="bucket">Aging</button>
    <button data-tab="month">Month</button>
  </nav>
  <main class="grid">
    <section class="card">
      <div class="gauge">
        <svg viewBox="0 0 320 320"><g id="ticks"></g><g id="segments"></g>
          <circle cx="160" cy="160" r="86" fill="#0a1a15" stroke="rgba(232,185,120,.18)"/></svg>
        <div class="gc"><div class="gval"><span id="gv">0</span>%</div><div class="gof" id="gof">of target</div></div>
      </div>
      <div class="gfoot"><div class="a" id="gAmount">—</div><div class="c" id="gCap">—</div></div>
    </section>
    <section class="card treecard">
      <div class="treehead" id="treeHead"></div>
      <svg class="treesvg" id="treeSvg" role="tree" aria-label="Collections tree" preserveAspectRatio="xMidYMin meet"></svg>
    </section>
    <aside class="card profile">
      <div class="pc" id="pCrumb">—</div>
      <h2 class="pt" id="pTitle">Collected</h2>
      <div class="pb"><span class="v" id="pPct">0%</span><span class="u">of invoiced</span></div>
      <div class="pn">
        <div><b id="pCollected">—</b><span>Collected</span></div>
        <div><b id="pInvoiced">—</b><span id="pInvoicedLabel">Invoiced</span></div>
        <div><b id="pOutstanding">—</b><span>Outstanding</span></div>
        <div><b id="pVat">—</b><span id="pVatLabel">VAT</span></div>
      </div>
      <div class="ph"><span>Month by month</span><span>collected against invoiced</span></div>
      <svg class="chart" id="pChart" viewBox="0 0 300 150" preserveAspectRatio="none"></svg>
      <div class="ptop" id="pTop"></div>
      <p class="pnote" id="pNote">—</p>
    </aside>
  </main>
  <section class="card" style="margin-top:16px">
    <div class="crumb" id="listCrumb" style="margin-bottom:6px">Open invoices, largest balance first</div>
    <div style="overflow:auto"><table id="tbl"><thead></thead><tbody></tbody></table></div>
  </section>
  <footer>
    <div><b style="display:block;color:var(--ink)">Moamen Altanahy</b>Invoicing and collections · 14% VAT · partial payments
      <div id="dataNote" style="margin-top:4px;color:#5f7c72"></div></div>
    <div><a href="/" id="footApp">The app</a> · <a href="/status" id="footStatus">System status</a> · <a href="/api/dash/powerbi/fact_invoices.csv" id="footPbi">Power BI export</a></div>
  </footer>
</div>
<script>
(function(){
  // The choice survives the visit, and the digits follow it: English reads Western digits,
  // Arabic reads Arabic-Indic ones.
  var LANG=(function(){try{return localStorage.getItem("vat_lang")==="ar"?"ar":"en";}catch(e){return "en";}})();
  var S={fy:null,q:null,tab:"customer",meta:null,summary:null,trend:[],tree:null,sel:null,filter:"",invoices:[]};
  var T={
    en:{of:"of invoiced",collected:"Collected",whole:"All invoices",actual:"Collected",target:"Invoiced",
        gap:"Outstanding",growth:"Change on last month",search:"Search the tree",reset:"Reset",replay:"Replay",
        levels:"Levels",best:"best",worst:"worst",bestIs:"Best line is",worstIs:"weakest is",
        changeOn:"Change on last month",largest:"Largest lines",over:"over",left:"still open",
        tabCustomer:"Customer",tabBucket:"Aging",tabMonth:"Month",tabStatus:"Status",
        behind:"Still open",ahead:"Collected above invoiced",onTarget:"Fully collected",
        periods:"Month by month",gold:"collected against invoiced",
        invLabel:"Invoiced",openList:"Open invoices, largest balance first",
        capCollected:"collected of",capInvoiced:"invoiced",
        thInvoice:"Invoice",thCustomer:"Customer",thIssued:"Issued",thDue:"Due",thBucket:"Bucket",
        thTotal:"Total",thPaid:"Paid",thBalance:"Balance",emptyList:"No invoices for this selection.",
        footApp:"The app",footStatus:"System status",footPbi:"Power BI export"},
    ar:{of:"من المفوتر",collected:"المحصّل",whole:"كل الفواتير",actual:"المحصّل",target:"المفوتر",
        gap:"المتبقي",growth:"التغير عن الشهر السابق",search:"ابحث في الشجرة",reset:"إعادة",replay:"إعادة العرض",
        levels:"المستويات",best:"الأفضل",worst:"الأضعف",bestIs:"أفضل بند هو",worstIs:"وأضعف بند هو",
        changeOn:"التغير عن الشهر السابق",largest:"أكبر البنود",over:"زيادة",left:"متبقٍ",
        tabCustomer:"العميل",tabBucket:"التقادم",tabMonth:"الشهر",tabStatus:"الحالة",
        behind:"المتبقي",ahead:"المحصّل أعلى من المفوتر",onTarget:"محصّل بالكامل",
        periods:"الشهر بالشهر",gold:"المحصّل مقابل المفوتر",
        invLabel:"المفوتر",openList:"الفواتير المفتوحة، الأكبر رصيدًا أولاً",
        capCollected:"محصّل من",capInvoiced:"مفوتر",
        thInvoice:"الفاتورة",thCustomer:"العميل",thIssued:"تاريخ الإصدار",thDue:"الاستحقاق",thBucket:"التقادم",
        thTotal:"الإجمالي",thPaid:"المدفوع",thBalance:"المتبقي",emptyList:"مفيش فواتير في الاختيار ده.",
        footApp:"التطبيق",footStatus:"حالة النظام",footPbi:"تصدير Power BI"}
  };
  function t(k){return (T[LANG]&&T[LANG][k])||k;}
  function digits(v){var s=String(v);if(LANG!=="ar")return s;return s.replace(/[0-9]/g,function(d){return "٠١٢٣٤٥٦٧٨٩"[+d];}).replace(/\./g,"٫");}
  function el(i){return document.getElementById(i);}
  function money(v){v=Number(v)||0;var a=Math.abs(v);if(a>=1e6)return digits("$"+(v/1e6).toFixed(2)+"M");if(a>=1e3)return digits("$"+(v/1e3).toFixed(1)+"K");return digits("$"+v.toFixed(0));}
  function pct(v){return (v===null||v===undefined)?"—":digits((Math.round(v*10)/10)+"%");}
  function esc(s){return String(s==null?"":s).replace(/[&<>"]/g,function(c){return {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c];});}
  function get(u){return fetch(u).then(function(r){if(!r.ok)throw new Error("HTTP "+r.status);return r.json();});}

  // ---------- the ring
  var SEG=40,SR=112,TR=152,built=false,ringRaf=null;
  function build(){ if(built)return; var tk="",sg="";
    for(var i=0;i<72;i++){var d=i*5,r=(d-90)*Math.PI/180;
      tk+='<line x1="'+(160+TR*Math.cos(r)).toFixed(1)+'" y1="'+(160+TR*Math.sin(r)).toFixed(1)+'" x2="'+(160+(TR-7)*Math.cos(r)).toFixed(1)+'" y2="'+(160+(TR-7)*Math.sin(r)).toFixed(1)+'" stroke="rgba(139,167,157,.28)"/>';}
    for(var s=0;s<SEG;s++){var a0=-90+s*(360/SEG)+1.5,a1=-90+(s+1)*(360/SEG)-1.5;
      var p0=[160+SR*Math.cos(a0*Math.PI/180),160+SR*Math.sin(a0*Math.PI/180)],p1=[160+SR*Math.cos(a1*Math.PI/180),160+SR*Math.sin(a1*Math.PI/180)];
      sg+='<path class="seg" d="M'+p0[0].toFixed(2)+' '+p0[1].toFixed(2)+' A'+SR+' '+SR+' 0 0 1 '+p1[0].toFixed(2)+' '+p1[1].toFixed(2)+'" stroke="rgba(120,150,138,.16)" stroke-width="20" fill="none"/>';}
    el("ticks").innerHTML=tk; el("segments").innerHTML=sg; built=true;}
  function setSeg(v){var on=Math.round(SEG*Math.max(0,Math.min(v,100))/100),s=el("segments").querySelectorAll(".seg");
    for(var i=0;i<s.length;i++){s[i].setAttribute("stroke", i<on?"#e8b978":"rgba(120,150,138,.16)");}}
  function gauge(v){
    build();
    if(ringRaf) cancelAnimationFrame(ringRaf);
    var from=parseFloat(el("gv").dataset.v||"0")||0, t0=performance.now();
    function step(now){var p=Math.min((now-t0)/900,1),e=1-Math.pow(1-p,3);setSeg(from+(v-from)*e);if(p<1)ringRaf=requestAnimationFrame(step);}
    ringRaf=requestAnimationFrame(step);
    count(el("gv"),v,1);
  }
  function count(node,target,dec){
    if(!node)return; var start=parseFloat(node.dataset.v||"0")||0,t0=performance.now();
    function step(now){var p=Math.min((now-t0)/700,1),e=1-Math.pow(1-p,3),val=start+(target-start)*e;
      node.textContent=digits(val.toFixed(dec)); if(p<1)requestAnimationFrame(step); else node.dataset.v=String(target);}
    requestAnimationFrame(step);
  }
  function animatePct(node,target){
    if(!node)return; var start=parseFloat(node.dataset.v||"0")||0,t0=performance.now();
    function step(now){var p=Math.min((now-t0)/700,1),e=1-Math.pow(1-p,3),v=start+(target-start)*e;
      node.textContent=(Math.round(v*10)/10)+"%"; if(p<1)requestAnimationFrame(step); else node.dataset.v=String(target);}
    requestAnimationFrame(step);
  }

  // ---------- the tree: SVG rows with connector lines, opening in place
  var DIM_ORDER=["customer","bucket","month","status"], ROWH=46, INDENT=18, PADX=6;
  function dims(){var out=[S.tab];DIM_ORDER.forEach(function(d){if(d!==S.tab)out.push(d);});return out;}
  function nodeId(f){var k=Object.keys(f).sort().map(function(x){return x+":"+f[x];});return k.length?k.join("/"):"root";}
  function makeRoot(){
    var k=S.summary?S.summary.kpis:{invoiced:0,collected:0,outstanding:0,collected_pct:0};
    return {id:"root",depth:0,dim:null,key:null,filters:{},label:t("whole"),
      actual:k.collected,target:k.invoiced,pct:k.collected_pct,gap:k.invoiced-k.collected,
      growth:null,children:null,expanded:true,best:null,worst:null};
  }
  function nodeFromRow(r,depth,dim,filters){
    var f={};Object.keys(filters).forEach(function(x){f[x]=filters[x];});f[dim]=r.key;
    return {id:nodeId(f),depth:depth,dim:dim,key:r.key,filters:f,
      label:(LANG==="ar"?r.label_ar:r.label_en),
      actual:r.collected,target:r.invoiced,pct:r.collected_pct,gap:r.invoiced-r.collected,
      growth:(r.growth_pp===undefined?null:r.growth_pp),share:r.share_pct,
      children:null,expanded:false,best:null,worst:null};
  }
  function bestWorst(n){
    var kids=(n.children||[]).filter(function(c){return c.target>0;});
    if(!kids.length){n.best=null;n.worst=null;return;}
    var s=kids.slice().sort(function(a,b){return b.pct-a.pct;});
    n.best=s[0];n.worst=s[s.length-1];
  }
  function pathLabel(n){var names=[],cur=n;while(cur&&cur.depth>0){names.unshift(cur.label);cur=cur.parent;}return names.length?names.join(" · "):t("whole");}
  function filterQs(n){var p=[];Object.keys(n.filters).forEach(function(k){p.push(k+"="+encodeURIComponent(n.filters[k]));});return p.length?"&"+p.join("&"):"";}
  function baseQuery(){var p=[];if(S.fy)p.push("fy="+S.fy);if(S.q)p.push("q="+S.q);return p.length?"?"+p.join("&"):"";}
  function loadChildren(n,limit){
    var dim=dims()[n.depth];
    if(!dim)return Promise.resolve([]);
    return get("/api/dash/children"+baseQuery()+"&by="+dim+"&limit="+(limit||8)+filterQs(n)).then(function(res){
      var kids=res.rows.map(function(r){return nodeFromRow(r,n.depth+1,dim,n.filters);});
      kids.forEach(function(k){k.parent=n;});
      n.children=kids;bestWorst(n);return kids;});
  }
  function visibleRows(){
    var all=!!S.filter,rows=[];
    function walk(n){rows.push(n);if((n.expanded||all)&&n.children)n.children.forEach(walk);}
    walk(S.tree.root);
    if(!S.filter)return rows;
    var keep={},needle=S.filter.toLowerCase();
    function mark(n){var hit=n.label.toLowerCase().indexOf(needle)>=0,ch=false;
      (n.children||[]).forEach(function(c){if(mark(c))ch=true;});
      if(hit||ch)keep[n.id]=true;return hit||ch;}
    mark(S.tree.root);
    return rows.filter(function(n){return keep[n.id];});
  }
  function renderTree(animate){
    var svg=el("treeSvg"),host=svg.parentNode;
    var W=Math.max(260,Math.floor(host.clientWidth)-4);
    var rows=visibleRows(),H=rows.length*(ROWH+6)+6;
    svg.setAttribute("viewBox","0 0 "+W+" "+H);svg.setAttribute("width",W);svg.setAttribute("height",H);svg.style.height=H+"px";
    var rtl=(LANG==="ar"),conns=[],body=[],y=4,pos={};
    rows.forEach(function(n){
      var d=Math.min(n.depth,4),w=W-PADX*2-d*INDENT;
      var x=rtl?(W-PADX-w-d*INDENT):(PADX+d*INDENT);
      var sel=(S.sel&&S.sel.id===n.id)?" sel":"",over=(n.pct>100)?" over":"";
      var hasKids=n.depth<3&&n.key!=="__other__";
      var lx=rtl?(x+w-12):(x+12),px=rtl?(x+12):(x+w-12);
      var anchor=rtl?"end":"start",anchor2=rtl?"start":"end";
      var grow=(n.growth===null||n.growth===undefined)?"—":((n.growth>=0?"+":"")+(Math.round(n.growth*10)/10)+"pp");
      var gapTxt=money(Math.abs(n.gap))+" "+(n.gap>0?t("left"):t("over"));
      var maxChars=Math.max(8,Math.floor((w-108)/6.2));
      var shown=n.label.length>maxChars?n.label.slice(0,maxChars-1)+"…":n.label;
      var badge="";
      if(S.sel&&S.sel.best&&S.sel.best.id===n.id)badge='<circle cx="'+(rtl?x+8:x+w-8)+'" cy="'+(y+9)+'" r="3.4" fill="#eccf75"/>';
      if(S.sel&&S.sel.worst&&S.sel.worst.id===n.id)badge='<circle cx="'+(rtl?x+8:x+w-8)+'" cy="'+(y+9)+'" r="3.4" fill="#f47c2d"/>';
      var caret=hasKids?('<path class="tcaret" d="'+(n.expanded
        ?"M"+(rtl?x+w-14:x+6)+" "+(y+ROWH/2-2)+" l6 6 l-6 6 z"
        :"M"+(rtl?x+w-16:x+6)+" "+(y+ROWH/2-4)+" l6 6 l-6 -6 z")+'"/>'):"";
      var barW=Math.max(0,w-24),barFill=Math.min(Math.max(n.pct,0),100)/100*barW;
      body.push('<g class="trow" data-id="'+esc(n.id)+'" style="opacity:0;transform:translateX('+(rtl?'10':'-10')+'px)">'+
        '<rect class="tnode'+sel+over+'" x="'+x.toFixed(1)+'" y="'+y+'" width="'+w.toFixed(1)+'" height="'+ROWH+'" rx="10"/>'+
        '<text class="tlab" x="'+lx+'" y="'+(y+17)+'" text-anchor="'+anchor+'">'+esc(shown)+'</text>'+
        '<text class="tpct" x="'+px+'" y="'+(y+17)+'" text-anchor="'+anchor2+'">'+pct(n.pct)+'</text>'+
        '<text class="tsub" x="'+lx+'" y="'+(y+32)+'" text-anchor="'+anchor+'">'+money(n.actual)+' / '+money(n.target)+'</text>'+
        '<text class="tval" x="'+px+'" y="'+(y+32)+'" text-anchor="'+anchor2+'">'+esc(gapTxt)+' · '+grow+'</text>'+
        '<rect x="'+(x+12)+'" y="'+(y+38)+'" width="'+barW.toFixed(1)+'" height="3" rx="1.5" fill="rgba(120,150,138,.22)"/>'+
        '<rect x="'+(x+12)+'" y="'+(y+38)+'" width="'+barFill.toFixed(1)+'" height="3" rx="1.5" fill="url(#tbar)"/>'+
        badge+caret+'</g>');
      pos[n.id]={x:x,w:w,y:y,d:d};y+=ROWH+6;
    });
    rows.forEach(function(n){
      if(!(n.expanded||S.filter)||!n.children)return;
      var shownKids=n.children.filter(function(c){return pos[c.id];});
      if(!shownKids.length)return;
      var p=pos[n.id],last=pos[shownKids[shownKids.length-1].id];
      var cx=rtl?(W-PADX-p.d*INDENT-INDENT/2):(PADX+p.d*INDENT+INDENT/2);
      conns.push('<path class="tconn" d="M'+cx+' '+(p.y+ROWH)+' V'+(last.y+ROWH/2)+'"/>');
      shownKids.forEach(function(c){var cp=pos[c.id],edge=rtl?(cp.x+cp.w):cp.x;
        conns.push('<path class="tconn" d="M'+cx+' '+(cp.y+ROWH/2)+' H'+edge+'"/>');});
    });
    svg.innerHTML='<defs><linearGradient id="tbar" x1="0" y1="0" x2="1" y2="0">'+
      '<stop offset="0%" stop-color="#f47c2d"/><stop offset="100%" stop-color="#eccf75"/></linearGradient></defs>'+
      conns.join("")+body.join("");
    Array.prototype.forEach.call(svg.querySelectorAll(".trow"),function(g,i){
      g.onclick=function(){pick(g.getAttribute("data-id"));};
      setTimeout(function(){g.style.opacity="1";g.style.transform="translateX(0)";},animate?Math.min(i*34,420)+20:0);
    });
    var head=el("treeHead");
    if(head){
      var deep=Math.max.apply(null,rows.map(function(n){return n.depth;}));
      head.innerHTML='<span>'+esc(t("levels"))+' '+(deep+1)+'</span><span><i class="dotBest"></i>'+esc(t("best"))+' <i class="dotWorst"></i>'+esc(t("worst"))+'</span>';
    }
  }
  function pick(id){
    var n=S.tree.index[id];
    if(!n)return;
    S.sel=n;
    if(n.depth<3&&n.key!=="__other__"){
      if(n.children){n.expanded=!n.expanded;renderTree(true);afterPick();}
      else{n.expanded=true;loadChildren(n).then(function(){
        n.children.forEach(function(k){S.tree.index[k.id]=k;});renderTree(true);afterPick();});}
    } else {renderTree(false);afterPick();}
  }
  function afterPick(){renderStatus();loadTrend().then(renderProfile).catch(renderProfile);}

  // ---------- the profile column
  function sentence(n){
    var open=n.target-n.actual;
    var head=n.label+": "+pct(n.pct)+" "+t("of")+", "+(open>0?t("behind")+" "+money(open):t("onTarget"));
    var bw="";
    if(n.best&&n.worst&&n.best.id!==n.worst.id){
      bw=". "+t("bestIs")+" "+n.best.label+" ("+pct(n.best.pct)+"), "+t("worstIs")+" "+n.worst.label+" ("+pct(n.worst.pct)+")";
    }
    var g=n.growth;
    if(g===null||g===undefined){var tr=S.trend||[];g=tr.length>1?(tr[tr.length-1].collected_pct-tr[tr.length-2].collected_pct):null;}
    var gt=(g===null||g===undefined)?"":". "+t("changeOn")+" "+((g>=0?"+":"")+(Math.round(g*10)/10)+"pp");
    return head+bw+gt+".";
  }
  function renderProfile(){
    var n=S.sel||S.tree.root;
    el("pCrumb").textContent=pathLabel(n);
    el("pTitle").textContent=t("collected");
    animatePct(el("pPct"),n.pct);
    el("pCollected").textContent=money(n.actual);
    el("pInvoiced").textContent=money(n.target);
    el("pOutstanding").textContent=money(n.gap);
    var vat=(S.summary&&S.summary.kpis)?S.summary.kpis.vat:0;
    el("pVat").textContent=money(vat);
    var vatLabel=el("pVatLabel");
    if(vatLabel) vatLabel.textContent = (n.depth>0) ? (LANG==="ar"?"ضريبة الشريحة":"VAT of the slice") : "VAT";
    draw(S.trend);
    var top=(n.children||[]).slice(0,4);
    el("pTop").innerHTML="<h3>"+esc(t("largest"))+"</h3>"+top.map(function(x){
      return "<div><span>"+esc(x.label)+"</span><b>"+money(x.target)+" · "+pct(x.pct)+"</b></div>";}).join("");
    el("pNote").textContent=sentence(n);
  }
  function draw(rows){
    var W=300,H=150,pad=8,base=H-16,top=10,n=Math.max(rows.length,1);
    var max=Math.max.apply(null,rows.map(function(r){return r.invoiced;}).concat([1]));
    var step=(W-pad*2)/n,bw=Math.min(18,step*0.6),out=[];
    rows.forEach(function(r,i){
      var hi=Math.max(2,(base-top)*r.invoiced/max),hc=Math.max(2,(base-top)*r.collected/max),x=pad+step*i+(step-bw)/2;
      out.push('<rect x="'+x.toFixed(1)+'" y="'+(base-hi).toFixed(1)+'" width="'+bw.toFixed(1)+'" height="'+hi.toFixed(1)+'" rx="2" fill="rgba(47,158,143,.55)"/>');
      out.push('<rect x="'+(x+bw*0.2).toFixed(1)+'" y="'+(base-hc).toFixed(1)+'" width="'+(bw*0.6).toFixed(1)+'" height="'+hc.toFixed(1)+'" rx="2" fill="#e8b978"/>');
      out.push('<text x="'+(x+bw/2).toFixed(1)+'" y="'+(H-3)+'" text-anchor="middle" font-size="7" fill="#5f7c72">'+esc(String(r.period).slice(2))+'</text>');
    });
    el("pChart").innerHTML=out.join("");
  }
  function renderStatus(){
    var n=S.sel||(S.tree?S.tree.root:null);
    if(!n)return;
    var open=n.target-n.actual;
    el("statusLine").innerHTML=Math.abs(open)<1?t("onTarget"):(t("behind")+" <b>"+money(open)+"</b>");
    el("gAmount").textContent=money(n.actual);
    el("gCap").textContent=money(n.actual)+" "+t("capCollected")+" "+money(n.target)+" "+t("capInvoiced");
  }
  function loadTrend(){
    var n=S.sel||S.tree.root;
    return get("/api/dash/trend"+baseQuery()+filterQs(n)).then(function(res){S.trend=res.rows;});
  }
  function renderTable(){
    var h=["thInvoice","thCustomer","thIssued","thDue","thBucket","thTotal","thPaid","thBalance"].map(t);
    el("tbl").querySelector("thead").innerHTML="<tr>"+h.map(function(x){return "<th>"+x+"</th>";}).join("")+"</tr>";
    el("tbl").querySelector("tbody").innerHTML=(S.invoices||[]).map(function(x){
      return "<tr><td>"+esc(x.number)+"</td><td>"+esc(x.customer)+"</td><td>"+esc(x.issue_date)+"</td><td>"+esc(x.due_date)+"</td><td>"+esc(x.bucket)+"</td><td class=n>"+money(x.total)+"</td><td class=n>"+money(x.paid)+"</td><td class=n>"+money(x.balance)+"</td></tr>";
    }).join("")||'<tr><td colspan="8"><div class="empty">No invoices for this selection.</div></td></tr>';
  }
  function refresh(animate){
    var q=baseQuery();
    el("treeSvg").classList.add("skel");
    Promise.all([get("/api/dash/summary"+q),get("/api/dash/children"+q+(q?"&":"?")+"by="+S.tab+"&limit=8"),
                 get("/api/dash/trend"+q),get("/api/dash/invoices"+q)]).then(function(r){
      S.summary=r[0];S.trend=r[2].rows;S.invoices=r[3].rows;
      S.tree={root:makeRoot(),index:{}};
      var kids=r[1].rows.map(function(x){return nodeFromRow(x,1,S.tab,{});});
      kids.forEach(function(k){k.parent=S.tree.root;S.tree.index[k.id]=k;});
      S.tree.root.children=kids;bestWorst(S.tree.root);
      if(S.trend.length>1){S.tree.root.growth=Math.round((S.trend[S.trend.length-1].collected_pct-S.trend[S.trend.length-2].collected_pct)*10)/10;}
      S.tree.index["root"]=S.tree.root;S.sel=S.tree.root;
      renderStatus();gauge(S.summary.kpis.collected_pct);
      renderTree(animate!==false);renderProfile();renderTable();
      el("treeSvg").classList.remove("skel");
    }).catch(function(e){el("treeSvg").classList.remove("skel");el("statusLine").textContent=e.message;});
  }
  function replay(){
    el("gv").dataset.v="0";el("gv").textContent="0";
    if(el("pPct")){el("pPct").dataset.v="0";el("pPct").textContent="0%";}
    gauge(S.summary?S.summary.kpis.collected_pct:0);
    renderTree(true);renderProfile();
  }
  function pills(){
    var m=S.meta;if(!m)return;
    el("fyPills").innerHTML=m.years.map(function(y){return '<button data-fy="'+y+'" class="'+(y===S.fy?"on":"")+'">'+y+'</button>';}).join("");
    Array.prototype.forEach.call(el("fyPills").querySelectorAll("button"),function(b){b.onclick=function(){S.fy=+b.getAttribute("data-fy");S.sel=null;pills();refresh(true);};});
    var qs=["","1","2","3","4"];
    el("qPills").innerHTML=qs.map(function(x){var on=(S.q===null&&x==="")||String(S.q)===x;
      return '<button data-q="'+x+'" class="'+(on?"on":"")+'">'+(x===""?"All":"Q"+x)+'</button>';}).join("");
    Array.prototype.forEach.call(el("qPills").querySelectorAll("button"),function(b){b.onclick=function(){var v=b.getAttribute("data-q");S.q=v===""?null:+v;S.sel=null;pills();refresh(true);};});
  }
  function lang(){
    document.documentElement.lang=LANG;
    document.documentElement.dir=(LANG==="ar")?"rtl":"ltr";
    el("lang-en").classList.toggle("on",LANG==="en");
    el("lang-ar").classList.toggle("on",LANG==="ar");
    el("gof").textContent=t("of");
    el("pInvoicedLabel").textContent=t("invLabel");
    el("listCrumb").textContent=t("openList");
    el("footApp").textContent=t("footApp");
    el("footStatus").textContent=t("footStatus");
    el("footPbi").textContent=t("footPbi");
    if(S.invoices&&S.invoices.length!==undefined)renderTable();
    el("q").placeholder=t("search");
    el("reset").textContent=t("reset");
    el("replay").textContent=t("replay");
    var labels={customer:"tabCustomer",bucket:"tabBucket",month:"tabMonth",status:"tabStatus"};
    Array.prototype.forEach.call(document.querySelectorAll("#tabs button"),function(b){b.textContent=t(labels[b.getAttribute("data-tab")]);});
    if(S.meta)pills();
    if(S.tree){renderStatus();renderTree(false);renderProfile();}
  }
  el("lang-en").onclick=function(){if(LANG!=="en"){LANG="en";try{localStorage.setItem("vat_lang","en");}catch(e){}lang();}};
  el("lang-ar").onclick=function(){if(LANG!=="ar"){LANG="ar";try{localStorage.setItem("vat_lang","ar");}catch(e){}lang();}};
  el("replay").onclick=replay;
  el("reset").onclick=function(){
    S.sel=null;S.filter="";el("q").value="";
    S.fy=(S.meta&&S.meta.years[0])||null;S.q=null;
    pills();refresh(true);
  };
  Array.prototype.forEach.call(document.querySelectorAll("#tabs button"),function(b){
    b.onclick=function(){S.tab=b.getAttribute("data-tab");S.sel=null;
      Array.prototype.forEach.call(document.querySelectorAll("#tabs button"),function(x){x.classList.toggle("on",x===b);});
      refresh(true);};});
  el("q").oninput=function(){
    S.filter=this.value.trim();
    if(!S.tree)return;
    if(S.filter&&S.tree.root.children&&S.tree.root.children.length<20){
      var old={};S.tree.root.children.forEach(function(k){old[k.id]=k;});
      loadChildren(S.tree.root,60).then(function(kids){
        kids.forEach(function(k){var before=old[k.id];if(before){k.children=before.children;k.expanded=before.expanded;}S.tree.index[k.id]=k;});
        renderTree(false);});
      return;
    }
    renderTree(false);
  };
  get("/api/dash/meta").then(function(m){
    S.meta=m;S.fy=m.years[0]||null;S.q=null;
    lang();pills();
    var note=document.getElementById("dataNote");
    if(note){note.textContent="Data: "+m.source.rows+" example invoices in this app's own database, each flagged as an example. Nothing is padded; the dashboard shows what the app has.";}
    refresh(true);
  }).catch(function(e){el("statusLine").textContent=e.message;});
})();
</script>
</body>
</html>`;
