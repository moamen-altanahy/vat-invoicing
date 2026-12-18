# Case study — VAT Invoicing and Receivables Aging

## The problem

Small suppliers in Egypt issue VAT invoices by hand: the 14% VAT is retyped into a spreadsheet, partial payments are tracked in a second file, and nobody can say which customer is 90 days late without opening every invoice. The arithmetic errors are the ones that cost money.

## The solution

Issues Egyptian VAT invoices at 14%, tracks partial payments, renders an Arabic PDF and reports receivables aging by bucket.

## What was hard

['Partial payments had to keep the aging buckets correct at any date, not just today, so every report takes an as-of date and computes from payments up to it.', 'Invoice numbers must be unique per year without a lock that serialises every request; the counter is a row updated inside the same transaction as the invoice.', 'The Arabic PDF has to render right-to-left text with embedded fonts inside a serverless function that ships a minimal filesystem.']

## Result

Measured on the deployment itself, from the run the status page links to:

- **46 tests passing** (36 unit/integration, 10 end-to-end), 0 failing.
- **94.7% line coverage**, 81.8% branch coverage, measured by the runner with the exclusions written in the config.
- **18.2 ms p95** over 200 requests at concurrency 10, 0 failed and 0 rate-limited.
- Run 50283927059 on commit 7c3e26e95c, 2026-12-18T11:16:52.619Z.

These numbers are written by CI into `status.json` and rendered at `/status`; none of them is typed by hand.

---

Numbers in this case study come from the status page of the live deployment (`/status`), which is written by
the CI pipeline from the real test, coverage and load runs.
