# Case study — VAT Invoicing and Receivables Aging

## The problem

Small suppliers in Egypt issue VAT invoices by hand: the 14% VAT is retyped into a spreadsheet, partial payments are tracked in a second file, and nobody can say which customer is 90 days late without opening every invoice. The arithmetic errors are the ones that cost money.

## The solution

Issues Egyptian VAT invoices at 14%, tracks partial payments, renders an Arabic PDF and reports receivables aging by bucket.

## What was hard

['Partial payments had to keep the aging buckets correct at any date, not just today, so every report takes an as-of date and computes from payments up to it.', 'Invoice numbers must be unique per year without a lock that serialises every request; the counter is a row updated inside the same transaction as the invoice.', 'The Arabic PDF has to render right-to-left text with embedded fonts inside a serverless function that ships a minimal filesystem.']

## Result

A working invoicing app where issuing an invoice, taking a payment and reading the aging report all read the same rows. The measured test count, coverage and response time are on the live /status page.

---

Numbers in this case study come from the status page of the live deployment (`/status`), which is written by
the CI pipeline from the real test, coverage and load runs.
