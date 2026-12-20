# Runbook — VAT invoicing and aging

## 1. Check the service

```bash
curl -s https://vat-invoicing.vercel.app/health | jq .
curl -s "https://vat-invoicing.vercel.app/reports/aging?as_of=$(date +%F)" | jq '.total_outstanding'
```

`/health` checks the database. The aging endpoint with today's date is the quickest read of the business state.

## 2. Run it locally

```bash
npm ci
export DATABASE_URL="postgresql://user:pass@host/db"
npm run migrate && npm run seed     # schema, then the fictional example records
npm run dev                         # API on :3000, React app on :5173
```

## 3. Environment

| Variable | Meaning |
| --- | --- |
| `DATABASE_URL` | Postgres connection string, required |
| `WRITE_LIMIT_PER_HOUR` | changes allowed per address per hour |
| `API_KEY` | when set, write routes require the `x-api-key` header |
| `APP_VERSION` | reported on `/health` |

## 4. Tests, the way CI runs them

```bash
npm test                       # unit and API tests with coverage
node tests/e2e.mjs             # end-to-end against a running app
node scripts/load-test.mjs     # 200 requests
node scripts/status-report.mjs # writes status.json
```

## 5. Deploy

Push to `main`; Vercel deploys `api/index.js` and the React build. `DATABASE_URL` and the limits come from the project
settings.

## 6. Rollback

Revert the commit and push. Invoices live in Postgres and the schema is created by migrations; a code rollback does not
roll back data, so an invoice issued by the bad version keeps its number.

## 7. Backup and restore

```bash
pg_dump "$DATABASE_URL" -Fc > vat-$(date +%F).dump
pg_restore -d "$DATABASE_URL" --clean --if-exists vat-$(date +%F).dump
```

No drill result is recorded in `status.json` for this project; the export is the only backup that exists.

## 8. When something looks wrong

1. `GET /health` — the database check.
2. `GET /invoices?status=issued` — the open invoices and their balances.
3. `GET /reports/aging?as_of=` — the same numbers the report page shows, for one date.
4. Take the request id from the response headers and grep the logs.

| Symptom | Likely cause | What to do |
| --- | --- | --- |
| Cannot edit an invoice | it is issued, not draft | void it (if unpaid) and issue a new one |
| Void refused | a payment exists | reverse the payment first |
| Payment refused | it exceeds the balance | check the balance; overpayment is refused by design |
| `429` on a write | the per-address budget | wait; raise it only for a test run |
| PDF shows "EXAMPLE RECORD" | the invoice is seeded demo data | expected; create a real invoice for a clean PDF |
