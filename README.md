# VAT Invoicing + Accounts Receivable Aging
**Live app:** <https://vat-invoicing.vercel.app>


Invoices with 14% Egyptian VAT, PDF output, partial payments, and an aging report
that shows who is overdue and by how many days.

Stack: Node.js 22+ (ESM), Express, PostgreSQL, PDFKit, React (Vite).

The starting records are fictional customers and invoices, all flagged `is_example`,
and every PDF for them says "EXAMPLE RECORD - NOT A REAL INVOICE".

## What it does

- Customers with payment terms (due date = issue date + terms, or set it yourself).
- Invoice lifecycle: **draft** (editable, deletable) -> **issued** (gets number `INV-2026-0001`, locked) -> **void** (only if no payments).
- VAT 14% on the invoice subtotal, rounded half-up to the piaster. Money is stored as integer piasters, never floats.
- Partial payments: balance goes down; overpaying is rejected; paying in full marks the invoice paid.
- PDF per issued invoice, with payments and balance due. Arabic customer names render correctly.
- Aging report as of any date: buckets Not due / 1-30 / 31-60 / 61-90 / 90+ days overdue, per customer and in total.
  Payments dated after the chosen date are ignored, so you can reproduce a past month-end report.
- React UI: invoice list, new invoice (live VAT preview), invoice page (edit draft, issue, pay, void, delete, PDF), aging report.
- One public instance stays usable: a request from one address can make a limited number of changes per hour.

## Run it

```bash
npm install
npm run build:web        # builds the React UI into web/dist
npm run seed             # optional: creates the starting records
npm start                # http://localhost:3000
```

With no `DATABASE_URL`, the app starts a local PostgreSQL itself (binaries come from the
`embedded-postgres` npm package, data in `./.pgdata`). To use your own PostgreSQL:

```bash
DATABASE_URL=postgres://user:pass@host:5432/dbname npm start
```

Tables are created automatically on start. Other settings:

| Variable | Purpose |
|---|---|
| `PORT` | HTTP port (default 3000) |
| `SELLER_NAME`, `SELLER_TAX_ID`, `SELLER_ADDRESS` | Your company details on the PDF |
| `API_KEY` | If set, every `/api` call needs header `x-api-key` (the bundled UI does not send it; use it for API-only deployments or put the app behind your own login) |
| `WRITE_LIMIT_PER_HOUR` | Changes allowed per address per hour on the public instance (unset means no limit) |

## Hosted

The app runs on a hosted PostgreSQL database, with the API and the built UI served by the
same Node process. Migrations run on start, and a database that slept while idle is retried
before the request fails.

## Tests

```bash
npm test
```

21 tests run against a real PostgreSQL (started and removed automatically): VAT rounding,
numbering (including 8 concurrent issues), payment rules, void rules, draft editing and deletion,
every aging bucket boundary (0, 1, 30, 31, 60, 61, 90, 91 days), partial-payment aging,
as-of-date behaviour, validation errors, the health check and PDF output.

## API

All amounts are integer piasters (`114000` = 1,140.00 EGP).

| Method | Path | Notes |
|---|---|---|
| GET/POST | `/api/customers` | `{name, tax_id?, address?, payment_terms_days?}` |
| GET | `/api/invoices?status=&customer_id=` | list with balance and state |
| POST | `/api/invoices` | `{customer_id, issue_date?, due_date?, notes?, items:[{description, qty, unit_price_cents}]}` -> draft |
| GET | `/api/invoices/:id` | items, payments, balance |
| PUT | `/api/invoices/:id` | edit a draft (items, dates, notes) |
| DELETE | `/api/invoices/:id` | delete a draft |
| POST | `/api/invoices/:id/issue` | assigns the number |
| POST | `/api/invoices/:id/void` | only without payments |
| POST | `/api/invoices/:id/payments` | `{amount_cents, paid_date?, method?, reference?}` |
| GET | `/api/invoices/:id/pdf` | issued/void invoices only |
| GET | `/api/reports/aging?as_of=YYYY-MM-DD` | defaults to today |
| GET | `/api/health` | `{ok, database}` |

Example:

```bash
curl -s -X POST localhost:3000/api/invoices -H 'content-type: application/json' \
  -d '{"customer_id":1,"items":[{"description":"Consulting","qty":2,"unit_price_cents":500000}]}'
```

## Layout

```
src/money.js     VAT and rounding (integers only)
src/service.js   business rules, aging report
src/pdf.js       invoice PDF
src/app.js       REST API
src/db.js        schema and pool
scripts/seed.js  starting records
test/            tests
web/             React UI
api/index.js     serverless entry
previews/        screenshots and a generated PDF
```

## Limits (read before using for real)

- **Not a legal e-invoice.** Egypt's Unified Electronic Invoice (ETA) integration is not built. That would be the next step: it needs ETA registration, tax-registration data and their API. Check the current ETA rules yourself before using this for real invoicing.
- One tax rate on the whole invoice (14%). No per-line rates, discounts, credit notes, or multi-currency (EGP only).
- No user login. Use `API_KEY` or a reverse proxy with auth if you expose it, and set `WRITE_LIMIT_PER_HOUR` on a public instance.
- PDF: Arabic works when a text field is Arabic only (names, addresses, descriptions). A single line that mixes Arabic with Latin text or digits may display in the wrong order. The PDF is English-labelled, not bilingual.
- Invoice numbers are gapless per issue year; drafts have no number.

## ملاحظات بالعربي

- الفلوس متخزنة بالقروش (أرقام صحيحة) عشان مفيش أخطاء كسور عشرية. ضريبة القيمة المضافة ١٤٪ بتتحسب على إجمالي الفاتورة وبتتقرّب لأقرب قرش.
- الفاتورة تبدأ مسودة (تتعدل وتتحذف)، وبعد الإصدار بياخد رقم زي `INV-2026-0001` وبيتقفل. الإلغاء مسموح بس لو مفيش دفعات.
- الدفعات الجزئية بتنقص الرصيد، ومينفعش تدفع أكتر من المتبقي.
- تقرير أعمار الديون بيقسم المتأخرات: لسه مستحقش / ١-٣٠ / ٣١-٦٠ / ٦١-٩٠ / أكتر من ٩٠ يوم، لكل عميل وإجمالي. تقدر تختار أي تاريخ.
- السجلات اللي بيبدأ بيها التطبيق وهمية ومعلّمة `is_example`، والـ PDF بتاعها مكتوب عليه إنها مش فاتورة حقيقية.
- ده مش ربط مع منظومة الفاتورة الإلكترونية لمصلحة الضرائب. دي خطوة جاية لو عايز تكمّل، وتتأكد من الشروط الحالية بنفسك.

## Reliability, security and scale

- **Errors.** Every response carries `X-Request-ID`, and error bodies repeat it, so a report can be
  traced to the server log. A wrong method on a known path answers `405` instead of a misleading
  `404`; a body that is not JSON answers `415`; a body over 200 KB answers `413`; invalid JSON
  answers `400`. PostgreSQL error codes are mapped to answers the caller can act on
  (unique violation `409`, foreign key `409`, check violation `400`, serialization failure `503`).
- **Security.** `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`,
  `Referrer-Policy: same-origin`, a restrictive `Permissions-Policy`, HSTS behind HTTPS, no
  `X-Powered-By`, a 200 KB body limit, per-address write throttling, and an optional shared API
  key (`API_KEY`).
- **Scale.** The invoice list sums payments once in a grouped join instead of running a subquery
  per row, so it stays linear as invoices grow. Lists accept `?limit=` and `?offset=` (capped at
  500) and report the filtered total in `X-Total-Count`. Indexes cover `status + issue_date`,
  `payments(invoice_id, paid_date)` and `invoice_items(invoice_id, position)`, which is what the
  list and the aging report actually read.
- **Tests.** 48 tests (`npm test`: 38 unit, 10 end-to-end) cover the money maths, the invoice lifecycle, concurrent
  numbering, the new headers, method and content-type answers, page limits, and that the list
  agrees with the single-invoice read for every row.

## Production status

This deployment reports its own numbers. `GET /status` is a page inside the app that shows the test
count, coverage, the last CI run, a live health probe and the measured p95 response time; the same
numbers are available as JSON at `GET /status.json`. They are written by the CI pipeline from the
test, coverage and load runs and committed back, never typed by hand.

- `GET /health` — dependency check, 200 when everything answers, 503 when one does not; no login.
- `GET /status` — the status page; `GET /status.json` — the raw numbers.
- `POST /api/errors` — browser error reports; `GET /api/errors/summary` — the count and the last few.
- `GET /api/metrics` — requests served, 5xx count and p50/p95/p99 latency for this process since it started (per instance, not fleet-wide).
- `docs/ARCHITECTURE.md`, `docs/DECISIONS.md`, `docs/RUNBOOK.md`, `docs/CASE-STUDY.md`.
