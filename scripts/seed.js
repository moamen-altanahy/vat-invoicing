// Starting records: fictional customers and invoices, all flagged is_example and marked on the PDF.
// Dates are relative to "today" (or SEED_TODAY=YYYY-MM-DD) so the aging report always shows every bucket.
import { makePool, migrate } from '../src/db.js';
import { startEmbedded } from '../src/embedded.js';
import * as svc from '../src/service.js';

export async function seedExample(pool, today = process.env.SEED_TODAY || new Date().toISOString().slice(0, 10)) {
  await pool.query('DELETE FROM payments WHERE invoice_id IN (SELECT id FROM invoices WHERE is_example)');
  await pool.query('DELETE FROM invoices WHERE is_example');
  await pool.query('DELETE FROM customers WHERE is_example');
  const mk = (name, tax, terms) => svc.createCustomer(pool, { name, tax_id: tax, payment_terms_days: terms, is_example: true, address: 'Cairo, Egypt' });
  const c = {
    nile: await mk('شركة النيل للتجارة', '100-200-301', 30),
    delta: await mk('Delta Foods Co.', '100-200-302', 30),
    cairo: await mk('Cairo Tech Solutions', '100-200-303', 15),
    alex: await mk('Alexandria Pharma', '100-200-304', 45),
    giza: await mk('Giza Builders', '100-200-305', 30),
    sinai: await mk('Sinai Tourism', '100-200-306', 30),
  };
  // [customer, daysAgoIssued, items, payments as [daysAgo, fractionOfTotal]]
  const plan = [
    [c.nile, 120, [['Web development (hours)', 40, 50000], ['Hosting (year)', 1, 360000]], [[100, 0.5]]],
    [c.nile, 20, [['Maintenance retainer', 1, 800000]], []],
    [c.delta, 95, [['Accounting system license', 3, 1250000]], []],
    [c.delta, 45, [['Data cleanup (hours)', 12.5, 90000]], [[30, 0.4]]],
    [c.cairo, 70, [['API integration', 1, 4500000]], [[40, 0.25], [10, 0.25]]],
    [c.cairo, 10, [['Support (hours)', 8, 75000]], []],
    [c.alex, 100, [['Inventory dashboard', 1, 2800000]], [[60, 1]]],   // fully paid: must not appear in aging
    [c.alex, 80, [['Custom reports', 5, 300000]], []],
    [c.giza, 25, [['Site survey app', 1, 1999900]], []],
    [c.giza, 5, [['Field visit day', 2, 500000]], []],
    [c.sinai, 150, [['Booking site redesign', 1, 6000000]], [[120, 0.3]]],
  ];
  const out = [];
  for (const [cust, ago, items, pays] of plan) {
    const issue = svc.addDays(today, -ago);
    const inv = await svc.createInvoice(pool, {
      customer_id: cust.id, issue_date: issue, is_example: true,
      items: items.map(([description, qty, unit_price_cents]) => ({ description, qty, unit_price_cents })),
    });
    const issued = await svc.issueInvoice(pool, inv.id);
    for (const [pAgo, frac] of pays) {
      const amount = frac === 1 ? issued.total_cents : Math.round(issued.total_cents * frac);
      await svc.addPayment(pool, issued.id, { amount_cents: amount, paid_date: svc.addDays(today, -pAgo), method: 'bank_transfer', reference: 'EXAMPLE' });
    }
    out.push(issued.number);
  }
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  let url = process.env.DATABASE_URL, emb;
  if (!url) { emb = await startEmbedded(); url = emb.url; }
  const pool = makePool(url);
  await migrate(pool);
  const nums = await seedExample(pool);
  console.log(`Created ${nums.length} starting invoices: ${nums.join(', ')}`);
  await pool.end();
  if (emb) await emb.stop();
}
