"""Build the static mirror of the invoicing dashboard for GitHub Pages.

Same page, with a snapshot of the app's own invoices inlined and fetch() shimmed, so the tabs, the
drill, the year and quarter pills, the language switch and the motion all work with no server.

    node -e "import('./dist/dashboard.js').then(m=>require('fs').writeFileSync('/tmp/vat-page.html', m.PAGE))"
    python3 scripts/build_static.py --page /tmp/vat-page.html --api https://vat-invoicing.vercel.app \
        --out /tmp/static/vat-invoicing.html
"""
import argparse
import json
import os
import urllib.request
from datetime import date

LIVE = "https://vat-invoicing.vercel.app"

BANNER = """
<div style="position:relative;z-index:5;background:linear-gradient(90deg,rgba(244,124,45,.16),rgba(54,155,131,.12));
  border-bottom:1px solid rgba(236,207,117,.35);padding:9px 22px;font:12.5px/1.5 'Segoe UI',Tahoma,sans-serif;color:#eccf75;
  display:flex;gap:14px;flex-wrap:wrap;align-items:center;justify-content:space-between">
  <span><b>Static snapshot</b> of the live dashboard, built %(when)s from the app's own database.
  Every control works; the numbers do not change because nothing is being written.</span>
  <a href="%(live)s/dashboard" style="color:#f47c2d;text-decoration:none;border-bottom:1px dotted rgba(244,124,45,.6)">Open the API-backed version &rarr;</a>
</div>
"""

SHIM = r"""
<script>
window.SNAPSHOT = %(snapshot)s;
(function(){
  var S = window.SNAPSHOT, TODAY = S.today;
  function bucket(inv){
    if(inv.balance <= 0) return "paid";
    if(inv.due_date >= TODAY) return "current";
    var d = (new Date(TODAY) - new Date(inv.due_date)) / 86400000;
    if(d <= 30) return "1-30"; if(d <= 60) return "31-60"; if(d <= 90) return "61-90"; return "90+";
  }
  function rows(f){
    return S.invoices.filter(function(i){
      if(i.status !== "issued") return false;
      if(f.fy && Number(i.issue_date.slice(0,4)) !== Number(f.fy)) return false;
      if(f.q && Math.floor((Number(i.issue_date.slice(5,7)) - 1)/3) + 1 !== Number(f.q)) return false;
      if(f.customer && String(i.customer_id) !== String(f.customer)) return false;
      if(f.status && i.status !== f.status) return false;
      if(f.bucket && bucket(i) !== f.bucket) return false;
      if(f.month && i.issue_date.slice(0,7) !== f.month) return false;
      return true;
    });
  }
  function sums(list){
    var o = {invoices: list.length, invoiced: 0, collected: 0, outstanding: 0, vat: 0, overdue: 0};
    list.forEach(function(i){
      o.invoiced += i.total; o.collected += i.paid; o.outstanding += i.balance; o.vat += i.vat;
      var b = bucket(i); if(b !== "paid" && b !== "current") o.overdue += i.balance;
    });
    o.collected_pct = o.invoiced ? Math.round(o.collected / o.invoiced * 10000)/100 : 0;
    ["invoiced","collected","outstanding","vat","overdue"].forEach(function(k){ o[k] = Math.round(o[k]*100)/100; });
    return o;
  }
  var LABELS = {customer:function(i){return [String(i.customer_id), i.customer, i.customer];},
                status:function(i){return [i.status, i.status, S.status_ar[i.status] || i.status];},
                bucket:function(i){var b=bucket(i); return [b, b, S.bucket_ar[b] || b];},
                month:function(i){var m=i.issue_date.slice(0,7); return [m, m, m];}};
  function breakdown(list, by){
    var groups = {}, order = [];
    list.forEach(function(i){
      var l = LABELS[by](i), k = l[0];
      if(!groups[k]){ groups[k] = {key:k, label_en:l[1], label_ar:l[2], invoices:0, invoiced:0, collected:0, outstanding:0}; order.push(k); }
      var g = groups[k]; g.invoices++; g.invoiced += i.total; g.collected += i.paid; g.outstanding += i.balance;
    });
    var total = order.reduce(function(a,k){ return a + groups[k].invoiced; }, 0);
    return order.map(function(k){
      var g = groups[k];
      ["invoiced","collected","outstanding"].forEach(function(f){ g[f] = Math.round(g[f]*100)/100; });
      g.collected_pct = g.invoiced ? Math.round(g.collected/g.invoiced*10000)/100 : 0;
      g.share_pct = total ? Math.round(g.invoiced/total*10000)/100 : 0;
      return g;
    }).sort(function(a,b){ return b.invoiced - a.invoiced; });
  }
  function params(url){
    var q = url.split("?")[1] || "", out = {};
    q.split("&").forEach(function(kv){ if(!kv) return; var p = kv.split("=");
      out[decodeURIComponent(p[0])] = decodeURIComponent(p[1] || ""); });
    return out;
  }
  function answer(url){
    var path = url.split("?")[0], p = params(url);
    var f = {fy:p.fy, q:p.q, customer:p.customer, status:p.status, bucket:p.bucket, month:p.month};
    if(path.indexOf("/api/dash/meta") === 0){
      var years = Array.from(new Set(S.invoices.map(function(i){ return Number(i.issue_date.slice(0,4)); }))).sort(function(a,b){return b-a;});
      return {source: S.source, years: years, quarters: [1,2,3,4], customers: S.customers,
        statuses: ["issued","draft","void"], buckets: ["current","1-30","31-60","61-90","90+"],
        totals: sums(rows({}))};
    }
    if(path.indexOf("/api/dash/summary") === 0){
      return {filters: f, kpis: sums(rows(f))};
    }
    if(path.indexOf("/api/dash/breakdown") === 0){
      var by = p.by || "customer", list = breakdown(rows(f), by), limit = Number(p.limit) || 9;
      if(list.length > limit){
        var head = list.slice(0, limit-1), tail = list.slice(limit-1);
        var t = tail.reduce(function(a,r){ return {invoiced:a.invoiced+r.invoiced, collected:a.collected+r.collected, outstanding:a.outstanding+r.outstanding, invoices:a.invoices+r.invoices}; }, {invoiced:0,collected:0,outstanding:0,invoices:0});
        t.key="__other__"; t.label_en="Other"; t.label_ar="أخرى";
        t.collected_pct = t.invoiced ? Math.round(t.collected/t.invoiced*10000)/100 : 0;
        head.push(t); list = head;
      }
      return {by: by, rows: list};
    }
    if(path.indexOf("/api/dash/children") === 0){
      var byc = p.by || "customer", limc = Number(p.limit) || 8;
      var listc = breakdown(rows(f), byc);
      if(listc.length > limc){
        var hc = listc.slice(0, limc-1), tc = listc.slice(limc-1);
        var agg = tc.reduce(function(a,r){ return {invoiced:a.invoiced+r.invoiced, collected:a.collected+r.collected,
          outstanding:a.outstanding+r.outstanding, invoices:a.invoices+r.invoices}; },
          {invoiced:0,collected:0,outstanding:0,invoices:0});
        agg.key="__other__"; agg.label_en="Other"; agg.label_ar="أخرى";
        agg.collected_pct = agg.invoiced ? Math.round(agg.collected/agg.invoiced*10000)/100 : 0;
        hc.push(agg); listc = hc;
      }
      // growth against the month before the latest month in this slice
      var monthsSeen = rows(f).map(function(i){ return i.issue_date.slice(0,7); }).sort();
      var lastMonth = monthsSeen[monthsSeen.length-1], prevMonth = null;
      if(lastMonth){
        var yy = Number(lastMonth.slice(0,4)), mm = Number(lastMonth.slice(5,7)) - 1;
        if(mm === 0){ yy -= 1; mm = 12; }
        prevMonth = yy + "-" + String(mm).padStart(2,"0");
      }
      var before = {};
      if(prevMonth){
        var pf = {}; Object.keys(f).forEach(function(k){ pf[k] = f[k]; }); pf.month = prevMonth;
        breakdown(rows(pf), byc).forEach(function(r){ before[r.key] = r.collected_pct; });
      }
      listc.forEach(function(r){
        var b0 = before[r.key];
        r.prev_collected_pct = (b0 === undefined ? null : b0);
        r.growth_pp = (b0 === undefined ? null : Math.round((r.collected_pct - b0)*100)/100);
      });
      return {by: byc, rows: listc};
    }
    if(path.indexOf("/api/dash/trend") === 0){
      var months = {}, order2 = [];
      rows(f).forEach(function(i){ var m = i.issue_date.slice(0,7);
        if(!months[m]){ months[m] = {period:m, invoiced:0, collected:0}; order2.push(m); }
        months[m].invoiced += i.total; months[m].collected += i.paid; });
      return {rows: order2.sort().map(function(m){ var x = months[m];
        x.invoiced = Math.round(x.invoiced*100)/100; x.collected = Math.round(x.collected*100)/100;
        x.collected_pct = x.invoiced ? Math.round(x.collected/x.invoiced*10000)/100 : 0; return x; })};
    }
    if(path.indexOf("/api/dash/invoices") === 0){
      var list2 = rows(f).map(function(i){
        return {number:i.number, customer:i.customer, issue_date:i.issue_date, due_date:i.due_date,
                bucket:bucket(i), total:i.total, paid:i.paid, balance:i.balance};
      }).sort(function(a,b){ return b.balance - a.balance; });
      return {rows: list2.slice(0, Number(p.limit) || 20)};
    }
    return {};
  }
  var real = window.fetch ? window.fetch.bind(window) : null;
  window.fetch = function(url, opts){
    var u = String(url);
    if(u.indexOf("/api/dash/") === 0){
      return Promise.resolve(new Response(JSON.stringify(answer(u)), {status:200, headers:{"content-type":"application/json"}}));
    }
    return real ? real(url, opts) : Promise.reject(new Error("offline"));
  };
})();
</script>
"""

BUCKET_AR = {"current": "غير مستحقة", "1-30": "١-٣٠ يومًا", "31-60": "٣١-٦٠ يومًا", "61-90": "٦١-٩٠ يومًا", "90+": "أكثر من ٩٠ يومًا"}
STATUS_AR = {"issued": "صادرة", "draft": "مسودة", "void": "ملغاة"}


def fetch_json(url):
    with urllib.request.urlopen(url, timeout=30) as fh:
        return json.loads(fh.read().decode("utf-8"))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--page", required=True, help="the served dashboard HTML")
    ap.add_argument("--api", default=LIVE)
    ap.add_argument("--out", required=True)
    args = ap.parse_args()

    raw = fetch_json(args.api + "/api/invoices")
    customers = {}
    invoices = []
    for r in raw:
        customers[r["customer_id"]] = r["customer_name"]
        total = round(r["total_cents"] / 100, 2)
        paid = round(r["paid_cents"] / 100, 2)
        invoices.append({
            "number": r["number"], "customer_id": r["customer_id"], "customer": r["customer_name"],
            "status": r["status"], "issue_date": r["issue_date"], "due_date": r["due_date"],
            "total": total, "paid": paid, "balance": round(r["balance_cents"] / 100, 2),
            "vat": round(r["total_cents"] * 14 / 114 / 100, 2),
        })
    snapshot = {
        "today": date.today().isoformat(),
        "source": {"name": "Invoices issued by this app, with 14% VAT and partial payments",
                   "id": "vat-invoicing", "rows": len(invoices)},
        "invoices": invoices,
        "customers": [{"id": k, "name": v} for k, v in sorted(customers.items())],
        "bucket_ar": BUCKET_AR, "status_ar": STATUS_AR,
    }

    page = open(args.page, encoding="utf-8").read()
    page = page.replace('href="/"', 'href="%s/"' % args.api)
    page = page.replace('href="/status"', 'href="%s/status"' % args.api)
    page = page.replace('href="/api/dash/powerbi/fact_invoices.csv"', 'href="%s/api/dash/powerbi/fact_invoices.csv"' % args.api)
    page = page.replace("<body>", "<body>" + BANNER % {"when": snapshot["today"], "live": args.api} + SHIM % {
        "snapshot": json.dumps(snapshot, separators=(",", ":"), ensure_ascii=False)}, 1)
    os.makedirs(os.path.dirname(args.out), exist_ok=True)
    with open(args.out, "w", encoding="utf-8") as fh:
        fh.write(page)
    print("wrote %s (%.1f KB, %d invoices)" % (args.out, os.path.getsize(args.out) / 1024, len(invoices)))


if __name__ == "__main__":
    main()
