# The star schema, exported from the database

Written by `scripts/export-star.mjs`, which reads the tables this service writes and nothing else:

    DATABASE_URL=... node scripts/export-star.mjs        # writes data/star/
    DATABASE_URL=... node scripts/export-star.mjs /tmp/x # somewhere else

Money is in piastres (cents), exactly as the service stores it, so a BI model divides by 100 for
pounds rather than trusting a rounded export.

| file | grain | keys |
| --- | --- | --- |
| `fact_invoice.csv` | one invoice | `invoice_id`, `customer_id` → `dim_customer`, `date_key` → `dim_date` (the issue date), plus `due_date`, `status`, VAT, totals, `paid_cents` and `outstanding_cents` |
| `fact_payment.csv` | one payment | `payment_id`, `invoice_id` → `fact_invoice`, `customer_id` → `dim_customer`, `date_key` → `dim_date` (the paid date) |
| `dim_customer.csv` | one customer | `customer_id`, with the payment terms the aging report uses |
| `dim_date.csv` | one calendar date any fact refers to | `date_key`, with year, quarter, month and `year_month` |

In Power BI: `fact_invoice[customer_id]` → `dim_customer`, `fact_invoice[date_key]` →
`dim_date[date_key]`, `fact_payment[invoice_id]` → `fact_invoice`. With those two relationships the
VAT by month, the margin per customer and the aging buckets are all one pivot.

The tests build a database, create invoices and payments through the API, export it, and check the
row counts against the database and that no fact key is orphaned.
