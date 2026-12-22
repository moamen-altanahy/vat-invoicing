# Architecture — VAT invoicing and receivables aging

**What it is.** Invoicing for an Egyptian business: customers with payment terms, invoices with 14% VAT, PDF output with
Arabic names, partial payments, and an aging report that shows who is overdue and by how many days. Money is stored as
integer piasters, never floats. The starting records are fictional and flagged `is_example`, and every PDF for them says
"EXAMPLE RECORD - NOT A REAL INVOICE".

**Live.** https://vat-invoicing.vercel.app · **Code.** https://github.com/moamen-altanahy/vat-invoicing

## Components

| Layer | Technology | Why |
| --- | --- | --- |
| API | Node 22, Express (`src/app.js`), one serverless entry (`api/index.js`) | the lifecycle rules are the product and belong on the server |
| Data | PostgreSQL | the invoice number sequence, the payment rows and the aging query need a database |
| PDF | PDFKit | an invoice PDF with Arabic customer names has to render, not approximate |
| Frontend | React (Vite) under `web/` | a small client over the JSON API |
| Hardening | request id, security headers, a per-address write budget, audit rows | one place for what every route needs |

## Invoice lifecycle

```
draft  -> issued (gets INV-2026-0001, locked)  -> void (only when there are no payments)
draft  -> deleted (only while draft)
issued -> payments (partial allowed, overpaying refused, full payment marks it paid)
```

VAT is 14% on the invoice subtotal, rounded half-up to the piaster. The aging report can be run as of any date and
ignores payments dated after that date, so a past month-end report can be reproduced.

## Data model

| Table | Carries |
| --- | --- |
| `customers` | name, terms (due date = issue date + terms, or an explicit date), `is_example` |
| `invoices` | number, status, issue and due dates, subtotal, VAT, total in piasters, `is_example` |
| `invoice_lines` | description, quantity, unit price, line total |
| `payments` | date, amount in piasters, method |
| `audit_log` | every write, with the request id |

Invariants: a draft can be edited, an issued invoice cannot; voiding is refused when a payment exists; a payment larger
than the balance is refused; the aging buckets come from the invoice date, the terms and the payments as of the chosen
date.

## Routes

- `GET /health`, `GET|POST /customers`, `GET|POST /invoices`, `GET|PUT|DELETE /invoices/:id`
- `POST /invoices/:id/issue`, `POST /invoices/:id/void`, `POST /invoices/:id/payments`, `GET /invoices/:id/pdf`
- `GET /reports/aging`

## Where the numbers on the status page come from

CI runs the unit and API tests with coverage, runs the end-to-end script against the started app, runs the load test (200
requests) and writes `status.json`. The committed run records 46 tests passed, 0 failed, coverage of 94.65% statements
(81.85% branches) and a p95 of 18.8 ms over 200 requests with 0 errors.

## Known limits

- A restore drill runs (scripts/restore-drill.mjs) and its report is committed at `docs/restore-drill.json`: 5 tables and 3 rows matched after restoring a backup into a scratch database.
- The example records are fictional by design and flagged in the data and in the PDF; a stranger must not mistake them for
  real invoices.
- Staging is a second deployment of the same code with its own database, at https://vat-invoicing-staging.vercel.app.

## Audit log (added 22 Dec 2026)

Every successful POST, PUT, PATCH and DELETE under `/api` writes one row to the `audit` table: the
action (`METHOD /path`), the full target URL, the request id that also appears in the `X-Request-ID`
response header, the client address, and the response status. A refused change (4xx/5xx) writes no
audit row — it changed nothing — and is captured by the error sink instead, so refusals are still
visible with the same request id.

`GET /api/audit?limit=50` returns the newest rows. That endpoint is the evidence behind the Security
row on the status page, which is why it exists as a route rather than as a log file nobody can read.
