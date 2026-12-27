import { expect, test } from '@playwright/test';

// The browser suite drives the page a visitor gets: the built React app served by the same Express
// app, talking to the same PostgreSQL the HTTP suite uses. Data is created through the API the page
// itself calls, so every assertion is about something a person could have done by hand.

interface Customer { id: number; name: string }
interface Invoice {
  id: number;
  number: string | null;
  status: string;
  balance_cents: number;
  total_cents: number;
}

const stamp = Date.now().toString().slice(-6);

async function newCustomer(request: import('@playwright/test').APIRequestContext, name: string): Promise<Customer> {
  const r = await request.post('/api/customers', { data: { name, payment_terms_days: 30 } });
  expect(r.status(), await r.text()).toBe(201);
  return (await r.json()) as Customer;
}

async function newInvoice(
  request: import('@playwright/test').APIRequestContext,
  customerId: number,
  amount: number,
): Promise<Invoice> {
  const r = await request.post('/api/invoices', {
    data: {
      customer_id: customerId,
      items: [{ description: 'Consulting hours', qty: 1, unit_price_cents: amount }],
    },
  });
  expect(r.status(), await r.text()).toBe(201);
  return (await r.json()) as Invoice;
}

test('the page loads and the app renders, with its own API answering', async ({ page }) => {
  const failures: string[] = [];
  page.on('requestfailed', (r) => failures.push(`${r.method()} ${r.url()}`));
  page.on('pageerror', (e) => failures.push(`pageerror: ${e.message}`));

  const health = await page.request.get('/api/health');
  expect(health.status()).toBe(200);

  const res = await page.goto('/');
  expect(res?.status()).toBe(200);
  await expect(page).toHaveTitle(/VAT Invoicing/i);
  // React mounted: the root the bundle fills is not empty.
  await expect(page.locator('#root')).not.toBeEmpty();
  await expect(page.getByText(/VAT Invoicing/i).first()).toBeVisible();
  expect(failures, failures.join('\n')).toEqual([]);
});

test('an issued invoice appears in the list with its number and balance', async ({ page, request }) => {
  const customer = await newCustomer(request, `E2E Customer ${stamp}`);
  const draft = await newInvoice(request, customer.id, 125000);
  const issued = await request.post(`/api/invoices/${draft.id}/issue`);
  expect(issued.status(), await issued.text()).toBe(200);
  const invoice = (await issued.json()) as Invoice;
  expect(invoice.number).toMatch(/^INV-\d{4}-\d{4}$/);

  await page.goto('/');
  await expect(page.getByText(invoice.number as string).first()).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText(`E2E Customer ${stamp}`).first()).toBeVisible();
});

test('a payment reduces the balance the page shows', async ({ page, request }) => {
  const customer = await newCustomer(request, `E2E Paid ${stamp}`);
  const draft = await newInvoice(request, customer.id, 100000);
  const issued = await request.post(`/api/invoices/${draft.id}/issue`);
  const invoice = (await issued.json()) as Invoice;

  const payment = await request.post(`/api/invoices/${invoice.id}/payments`, {
    data: { amount_cents: 40000 },
  });
  expect(payment.status(), await payment.text()).toBe(201);
  const after = (await payment.json()) as Invoice;
  expect(after.balance_cents).toBe(invoice.balance_cents - 40000);

  await page.goto('/');
  await expect(page.getByText(invoice.number as string).first()).toBeVisible({ timeout: 10_000 });
  // The page formats money as EGP with two decimals; the balance is what the API reports, so the
  // assertion follows the invoice rather than a number copied from it.
  const expected = (after.balance_cents / 100).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  await expect(page.getByText(expected).first()).toBeVisible();
});

test('the aging report lists an unpaid issued invoice', async ({ page, request }) => {
  const customer = await newCustomer(request, `E2E Aging ${stamp}`);
  const draft = await newInvoice(request, customer.id, 250000);
  const issued = await request.post(`/api/invoices/${draft.id}/issue`);
  const invoice = (await issued.json()) as Invoice;

  const report = await request.get('/api/reports/aging');
  expect(report.status()).toBe(200);
  const body = (await report.json()) as { customers: { customer_name: string; total_cents: number }[] };
  const row = body.customers.find((c) => c.customer_name === `E2E Aging ${stamp}`);
  expect(row, 'the aging report should carry the customer').toBeTruthy();
  // The invoice total carries the 14% VAT, so the aging figure is the issued total, not the net.
  expect(row?.total_cents).toBe(invoice.total_cents);

  await page.goto('/');
  await expect(page.getByText(invoice.number as string).first()).toBeVisible({ timeout: 10_000 });
});
