# Technical decisions — VAT invoicing

## D-001 — Money in integer piasters, VAT rounded once, half-up

**Chosen.** Amounts are integers in piasters; VAT is 14% of the subtotal rounded half-up to the piaster.
**Rejected.** Floats, or rounding per line and summing afterwards.
**Why.** A float invoice total and a float VAT amount disagree by a piaster an accountant will find, and rounding per line
then summing gives a different total from rounding the total.
**Cost.** Every boundary converts, and a change in the rounding rule changes historical totals.

## D-002 — The lifecycle is enforced on the server

**Chosen.** `draft` can be edited and deleted; `issue` assigns the number and locks it; `void` is refused when a payment
exists; overpaying is refused.
**Rejected.** Letting the client decide what is editable.
**Why.** An invoice number is a legal artefact; once issued it cannot change, and a voided invoice with a payment is a
contradiction.
**Cost.** Corrections after issue require a void plus a new invoice, which is slower and is the point.

## D-003 — The aging report is as-of, not now

**Chosen.** `GET /reports/aging?as_of=` recomputes buckets from invoices, terms and payments dated on or before that date.
**Rejected.** A stored aging table refreshed nightly.
**Why.** A month-end report has to be reproducible months later; a stored table answers only for today.
**Cost.** Each report run does the arithmetic over the open invoices.

## D-004 — Example records are flagged in the data and on the PDF

**Chosen.** Seeded customers and invoices carry `is_example`, and their PDFs print "EXAMPLE RECORD - NOT A REAL INVOICE".
**Rejected.** Seeding realistic-looking invoices with no marking.
**Why.** An invoicing app that shows a fake invoice looking real is a liability the moment someone forwards the PDF.
**Cost.** The demo data looks less convincing, which is the correct trade.

## D-005 — One public instance with a write budget

**Chosen.** A request from one address can make a limited number of changes per hour, configured by the environment.
**Rejected.** No limit, or an account system with logins for a demo.
**Why.** The live link is public; without a budget one script can fill the database.
**Cost.** A visitor who explores quickly can hit the limit, and the counter is per instance.

## D-006 — Numbers on the status page come from the run

**Chosen.** `status.json` is written from the test, e2e and load outputs.
**Rejected.** Typed numbers.
**Why.** The page must describe the deployed code.
**Cost.** CI needs write permission, and the commit carrying the numbers deploys.

## Limits of the free tier

- A restore drill runs and its report is committed: `scripts/restore-drill.mjs` restores a backup into a scratch database and compares every table's row count; the last run compared 5 tables and 3 rows and they matched (`docs/restore-drill.json`).
- Staging is a second deployment of the same code with its own database, at https://vat-invoicing-staging.vercel.app.
- The write budget is per instance.
