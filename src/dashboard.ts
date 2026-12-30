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

type Filters = { year?: number; quarter?: number; customer?: number; status?: string; bucket?: string };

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
const PAGE = String.raw`<!doctype html>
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
    <section class="card"><div class="tree" id="tree"></div></section>
    <aside class="card profile">
      <div class="pc" id="pCrumb">—</div>
      <h2 class="pt" id="pTitle">Collected</h2>
      <div class="pb"><span class="v" id="pPct">0%</span><span class="u">of invoiced</span></div>
      <div class="pn">
        <div><b id="pCollected">—</b><span>Collected</span></div>
        <div><b id="pInvoiced">—</b><span>Invoiced</span></div>
        <div><b id="pOutstanding">—</b><span>Outstanding</span></div>
        <div><b id="pVat">—</b><span>VAT</span></div>
      </div>
      <div class="ph"><span>Month by month</span><span>collected against invoiced</span></div>
      <svg class="chart" id="pChart" viewBox="0 0 300 150" preserveAspectRatio="none"></svg>
      <div class="ptop" id="pTop"></div>
    </aside>
  </main>
  <section class="card" style="margin-top:16px">
    <div class="crumb" style="margin-bottom:6px">Open invoices, largest balance first</div>
    <div style="overflow:auto"><table id="tbl"><thead></thead><tbody></tbody></table></div>
  </section>
  <footer>
    <div><b style="display:block;color:var(--ink)">Moamen Altanahy</b>Invoicing and collections · 14% VAT · partial payments
      <div id="dataNote" style="margin-top:4px;color:#5f7c72"></div></div>
    <div><a href="/">The app</a> · <a href="/status">System status</a> · <a href="/api/dash/powerbi/fact_invoices.csv">Power BI export</a></div>
  </footer>
</div>
<script>
(function(){
  var LANG="en", S={fy:null,q:null,tab:"customer",key:null,meta:null,rows:[],summary:null,trend:[]};
  var T={en:{of:"of target",collected:"Collected",whole:"All invoices"},ar:{of:"من المستهدف",collected:"المحصّل",whole:"كل الفواتير"}};
  function t(k){return (T[LANG]&&T[LANG][k])||k;}
  function el(i){return document.getElementById(i);}
  function money(v){var a=Math.abs(v||0);if(a>=1e6)return "$"+(v/1e6).toFixed(2)+"M";if(a>=1e3)return "$"+(v/1e3).toFixed(1)+"K";return "$"+(v||0).toFixed(0);}
  function pct(v){return (v===null||v===undefined)?"—":(Math.round(v*10)/10)+"%";}
  function esc(s){return String(s==null?"":s).replace(/[&<>"]/g,function(c){return {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c];});}
  function get(u){return fetch(u).then(function(r){if(!r.ok)throw new Error("HTTP "+r.status);return r.json();});}
  var SEG=40,SR=112,TR=152,built=false;
  function build(){ if(built)return; var tk="",sg="";
    for(var i=0;i<72;i++){var d=i*5,r=(d-90)*Math.PI/180;
      tk+='<line x1="'+(160+TR*Math.cos(r)).toFixed(1)+'" y1="'+(160+TR*Math.sin(r)).toFixed(1)+'" x2="'+(160+(TR-7)*Math.cos(r)).toFixed(1)+'" y2="'+(160+(TR-7)*Math.sin(r)).toFixed(1)+'" stroke="rgba(139,167,157,.28)"/>';}
    for(var s=0;s<SEG;s++){var a0=-90+s*(360/SEG)+1.5,a1=-90+(s+1)*(360/SEG)-1.5;
      var p0=[160+SR*Math.cos(a0*Math.PI/180),160+SR*Math.sin(a0*Math.PI/180)],p1=[160+SR*Math.cos(a1*Math.PI/180),160+SR*Math.sin(a1*Math.PI/180)];
      sg+='<path class="seg" d="M'+p0[0].toFixed(2)+' '+p0[1].toFixed(2)+' A'+SR+' '+SR+' 0 0 1 '+p1[0].toFixed(2)+' '+p1[1].toFixed(2)+'" stroke="rgba(120,150,138,.16)" stroke-width="20" fill="none"/>';}
    el("ticks").innerHTML=tk; el("segments").innerHTML=sg; built=true;}
  function gauge(v){ build(); var on=Math.round(SEG*Math.max(0,Math.min(v,100))/100);
    var s=el("segments").querySelectorAll(".seg");
    for(var i=0;i<s.length;i++){s[i].setAttribute("stroke", i<on?"#e8b978":"rgba(120,150,138,.16)");}
    el("gv").textContent=(Math.round(v*10)/10).toFixed(1);}
  function qs(){var p=[];if(S.fy)p.push("fy="+S.fy);if(S.q)p.push("q="+S.q);
    if(S.key)p.push((S.tab==="customer"?"customer":S.tab)+"="+encodeURIComponent(S.key));return p.length?"?"+p.join("&"):"";}
  function refresh(){
    var q=qs();
    Promise.all([get("/api/dash/summary"+q),get("/api/dash/breakdown"+q+(q?"&":"?")+"by="+S.tab),get("/api/dash/trend"+q),get("/api/dash/invoices"+q)]).then(function(r){
      S.summary=r[0];S.rows=r[1].rows;S.trend=r[2].rows;
      var k=S.summary.kpis;
      el("statusLine").innerHTML=(k.outstanding>0?"Outstanding by <b>"+money(k.outstanding)+"</b>":"Nothing outstanding");
      el("crumb").textContent="Invoices · collections · aging";
      gauge(k.collected_pct);
      el("gAmount").textContent=money(k.collected);
      el("gCap").textContent="collected of "+money(k.invoiced)+" invoiced";
      var head='<div class="node'+(S.key?"":" sel")+'" data-key=""><span class="l">'+esc(t("whole"))+'</span><span class="p">'+pct(k.collected_pct)+'</span><span class="v">'+money(k.collected)+'</span><span class="b"><i style="width:'+Math.min(k.collected_pct,100)+'%"></i></span></div>';
      el("tree").innerHTML=head+S.rows.map(function(x){
        return '<div class="node'+(S.key===x.key?" sel":"")+'" data-key="'+esc(x.key)+'"><span class="l">'+esc(LANG==="ar"?x.label_ar:x.label_en)+'</span><span class="p">'+pct(x.collected_pct)+'</span><span class="v">'+money(x.collected)+'</span><span class="b"><i style="width:'+Math.min(x.collected_pct,100)+'%"></i></span></div>';
      }).join("");
      Array.prototype.forEach.call(el("tree").querySelectorAll(".node"),function(n){
        n.onclick=function(){var kk=n.getAttribute("data-key")||"";S.key=(S.key===kk)?null:(kk||null);refresh();};});
      var row=S.key?S.rows.filter(function(x){return x.key===S.key;})[0]:null;
      var cur=row||{label_en:t("whole"),invoiced:k.invoiced,collected:k.collected,outstanding:k.outstanding,vat:k.vat,collected_pct:k.collected_pct};
      el("pCrumb").textContent=(LANG==="ar"?cur.label_ar||cur.label_en:cur.label_en);
      el("pPct").textContent=pct(cur.collected_pct);
      el("pCollected").textContent=money(cur.collected);
      el("pInvoiced").textContent=money(cur.invoiced);
      el("pOutstanding").textContent=money(cur.outstanding);
      el("pVat").textContent=money(k.vat);
      draw(S.trend);
      el("pTop").innerHTML="<h3>Largest lines</h3>"+S.rows.slice(0,4).map(function(x){
        return "<div><span>"+esc(LANG==="ar"?x.label_ar:x.label_en)+"</span><b>"+money(x.invoiced)+" · "+pct(x.collected_pct)+"</b></div>";}).join("");
      var h=["Invoice","Customer","Issued","Due","Bucket","Total","Paid","Balance"];
      el("tbl").querySelector("thead").innerHTML="<tr>"+h.map(function(x){return "<th>"+x+"</th>";}).join("")+"</tr>";
      el("tbl").querySelector("tbody").innerHTML=r[3].rows.map(function(x){
        return "<tr><td>"+esc(x.number)+"</td><td>"+esc(x.customer)+"</td><td>"+esc(x.issue_date)+"</td><td>"+esc(x.due_date)+"</td><td>"+esc(x.bucket)+"</td><td class=n>"+money(x.total)+"</td><td class=n>"+money(x.paid)+"</td><td class=n>"+money(x.balance)+"</td></tr>";
      }).join("")||'<tr><td colspan="8"><div class="empty">No invoices for this selection.</div></td></tr>';
    }).catch(function(e){el("statusLine").textContent=e.message;});
  }
  function draw(rows){
    var W=300,H=150,pad=8,base=H-16,top=10,n=Math.max(rows.length,1);
    var max=Math.max.apply(null,rows.map(function(r){return r.invoiced;}).concat([1]));
    var step=(W-pad*2)/n, bw=Math.min(18,step*0.6), out=[];
    rows.forEach(function(r,i){
      var hi=Math.max(2,(base-top)*r.invoiced/max), hc=Math.max(2,(base-top)*r.collected/max), x=pad+step*i+(step-bw)/2;
      out.push('<rect x="'+x.toFixed(1)+'" y="'+(base-hi).toFixed(1)+'" width="'+bw.toFixed(1)+'" height="'+hi.toFixed(1)+'" rx="2" fill="rgba(47,158,143,.55)"/>');
      out.push('<rect x="'+(x+bw*0.2).toFixed(1)+'" y="'+(base-hc).toFixed(1)+'" width="'+(bw*0.6).toFixed(1)+'" height="'+hc.toFixed(1)+'" rx="2" fill="#e8b978"/>');
      out.push('<text x="'+(x+bw/2).toFixed(1)+'" y="'+(H-3)+'" text-anchor="middle" font-size="7" fill="#5f7c72">'+esc(r.period.slice(2))+'</text>');
    });
    el("pChart").innerHTML=out.join("");
  }
  function pills(){
    var m=S.meta; if(!m) return;
    el("fyPills").innerHTML=m.years.map(function(y){return '<button data-fy="'+y+'" class="'+(y===S.fy?"on":"")+'">'+y+'</button>';}).join("");
    Array.prototype.forEach.call(el("fyPills").querySelectorAll("button"),function(b){b.onclick=function(){S.fy=+b.getAttribute("data-fy");S.key=null;pills();refresh();};});
    var qs=["","1","2","3","4"];
    el("qPills").innerHTML=qs.map(function(x){var on=(S.q===null&&x==="")||String(S.q)===x;return '<button data-q="'+x+'" class="'+(on?"on":"")+'">'+(x===""?"All":"Q"+x)+'</button>';}).join("");
    Array.prototype.forEach.call(el("qPills").querySelectorAll("button"),function(b){b.onclick=function(){var v=b.getAttribute("data-q");S.q=v===""?null:+v;S.key=null;pills();refresh();};});
  }
  el("lang-en").onclick=function(){LANG="en";document.documentElement.lang="en";document.documentElement.dir="ltr";el("lang-en").classList.add("on");el("lang-ar").classList.remove("on");el("gof").textContent="of target";refresh();};
  el("lang-ar").onclick=function(){LANG="ar";document.documentElement.lang="ar";document.documentElement.dir="rtl";el("lang-ar").classList.add("on");el("lang-en").classList.remove("on");el("gof").textContent="من المستهدف";refresh();};
  Array.prototype.forEach.call(document.querySelectorAll("#tabs button"),function(b){
    b.onclick=function(){S.tab=b.getAttribute("data-tab");S.key=null;
      Array.prototype.forEach.call(document.querySelectorAll("#tabs button"),function(x){x.classList.toggle("on",x===b);});refresh();};});
  get("/api/dash/meta").then(function(m){S.meta=m;S.fy=m.years[0]||null;pills();
    var note=document.getElementById("dataNote");
    if(note){ note.textContent = "Data: " + m.source.rows + " example invoices in this app's own database, each flagged as an example. Nothing is padded; the dashboard shows what the app has."; }
    refresh();}).catch(function(e){el("statusLine").textContent=e.message;});
})();
</script>
</body>
</html>`;
