import { computeTotals } from './money.js';
export class HttpError extends Error {
    status;
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}
const bad = (m) => new HttpError(400, m);
const conflict = (m) => new HttpError(409, m);
const notFound = (m) => new HttpError(404, m);
const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s));
const today = () => new Date().toISOString().slice(0, 10);
export function addDays(dateStr, n) {
    const d = new Date(dateStr + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
}
function cleanItems(items) {
    if (!Array.isArray(items) || items.length === 0)
        throw bad('Invoice needs at least one item');
    return items.map((it, i) => {
        const qty = Number(it.qty);
        const price = it.unit_price_cents;
        if (!it.description || !String(it.description).trim())
            throw bad(`Item ${i + 1}: description required`);
        if (!(qty > 0))
            throw bad(`Item ${i + 1}: qty must be > 0`);
        if (!Number.isInteger(price) || price < 0) {
            throw bad(`Item ${i + 1}: unit_price_cents must be a non-negative integer`);
        }
        return {
            description: String(it.description).trim(),
            qty,
            unit_price_cents: price,
        };
    });
}
export async function createCustomer(pool, c) {
    if (!c.name || !String(c.name).trim())
        throw bad('name required');
    const terms = (c.payment_terms_days ?? 30);
    if (!Number.isInteger(terms) || terms < 0)
        throw bad('payment_terms_days must be a non-negative integer');
    const { rows } = await pool.query(`INSERT INTO customers(name, tax_id, email, address, payment_terms_days, is_example)
     VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`, [String(c.name).trim(), c.tax_id ?? null, c.email ?? null, c.address ?? null, terms, !!c.is_example]);
    return rows[0];
}
export async function listCustomers(pool) {
    return (await pool.query('SELECT * FROM customers ORDER BY name')).rows;
}
async function writeItems(client, invoiceId, items) {
    await client.query('DELETE FROM invoice_items WHERE invoice_id=$1', [invoiceId]);
    for (let i = 0; i < items.length; i++) {
        const it = items[i];
        await client.query('INSERT INTO invoice_items(invoice_id, position, description, qty, unit_price_cents) VALUES ($1,$2,$3,$4,$5)', [invoiceId, i + 1, it.description, it.qty, it.unit_price_cents]);
    }
}
export async function createInvoice(pool, body) {
    const items = cleanItems(body.items);
    const { rows: cr } = await pool.query('SELECT * FROM customers WHERE id=$1', [body.customer_id]);
    if (!cr[0])
        throw bad('Unknown customer_id');
    const issue = body.issue_date ?? today();
    if (!isDate(issue))
        throw bad('issue_date must be YYYY-MM-DD');
    const due = body.due_date ?? addDays(issue, cr[0].payment_terms_days);
    if (!isDate(due))
        throw bad('due_date must be YYYY-MM-DD');
    if (due < issue)
        throw bad('due_date cannot be before issue_date');
    const t = computeTotals(items);
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const { rows } = await client.query(`INSERT INTO invoices(customer_id, issue_date, due_date, notes, subtotal_cents, vat_cents, total_cents, is_example)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`, [cr[0].id, issue, due, body.notes ?? null, t.subtotal_cents, t.vat_cents, t.total_cents, !!body.is_example]);
        await writeItems(client, rows[0].id, items);
        await client.query('COMMIT');
        return getInvoice(pool, rows[0].id);
    }
    catch (e) {
        await client.query('ROLLBACK');
        throw e;
    }
    finally {
        client.release();
    }
}
export async function updateDraft(pool, id, body) {
    const inv = await getInvoice(pool, id);
    if (inv.status !== 'draft')
        throw conflict('Only draft invoices can be edited');
    const items = cleanItems(body.items ?? inv.items);
    const issue = body.issue_date ?? inv.issue_date;
    const due = body.due_date ?? inv.due_date;
    if (!isDate(issue) || !isDate(due))
        throw bad('Dates must be YYYY-MM-DD');
    if (due < issue)
        throw bad('due_date cannot be before issue_date');
    const t = computeTotals(items);
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await client.query(`UPDATE invoices SET issue_date=$2, due_date=$3, notes=$4, subtotal_cents=$5, vat_cents=$6, total_cents=$7 WHERE id=$1`, [id, issue, due, body.notes === undefined ? inv.notes : body.notes, t.subtotal_cents, t.vat_cents, t.total_cents]);
        await writeItems(client, id, items);
        await client.query('COMMIT');
    }
    catch (e) {
        await client.query('ROLLBACK');
        throw e;
    }
    finally {
        client.release();
    }
    return getInvoice(pool, id);
}
// A draft has no number and no payments, so it can simply be removed.
export async function deleteDraft(pool, id) {
    const inv = await getInvoice(pool, id);
    if (inv.status !== 'draft')
        throw conflict('Only a draft can be deleted; issue it or leave it as it is');
    await pool.query('DELETE FROM invoices WHERE id=$1', [id]);
    return { deleted: true, id };
}
// Gapless-per-year numbering: INV-2026-0001. The counter row is locked inside the transaction.
export async function issueInvoice(pool, id) {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const { rows } = await client.query('SELECT * FROM invoices WHERE id=$1 FOR UPDATE', [id]);
        const inv = rows[0];
        if (!inv)
            throw notFound('Invoice not found');
        if (inv.status !== 'draft')
            throw conflict(`Invoice is already ${inv.status}`);
        const year = Number(String(inv.issue_date).slice(0, 4));
        const c = await client.query(`INSERT INTO invoice_counters(year,last_seq) VALUES ($1,1)
       ON CONFLICT (year) DO UPDATE SET last_seq = invoice_counters.last_seq + 1 RETURNING last_seq`, [year]);
        const number = `INV-${year}-${String(c.rows[0].last_seq).padStart(4, '0')}`;
        await client.query(`UPDATE invoices SET status='issued', number=$2 WHERE id=$1`, [id, number]);
        await client.query('COMMIT');
    }
    catch (e) {
        await client.query('ROLLBACK');
        throw e;
    }
    finally {
        client.release();
    }
    return getInvoice(pool, id);
}
export async function voidInvoice(pool, id) {
    const inv = await getInvoice(pool, id);
    if (inv.status === 'void')
        throw conflict('Already void');
    if (inv.status === 'draft')
        throw conflict('Drafts are deleted, not voided');
    if (inv.paid_cents > 0)
        throw conflict('Cannot void an invoice that has payments');
    await pool.query(`UPDATE invoices SET status='void' WHERE id=$1`, [id]);
    return getInvoice(pool, id);
}
export async function addPayment(pool, id, p) {
    if (!Number.isInteger(p.amount_cents) || p.amount_cents <= 0) {
        throw bad('amount_cents must be a positive integer');
    }
    const date = p.paid_date ?? today();
    if (!isDate(date))
        throw bad('paid_date must be YYYY-MM-DD');
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const { rows } = await client.query('SELECT * FROM invoices WHERE id=$1 FOR UPDATE', [id]);
        const inv = rows[0];
        if (!inv)
            throw notFound('Invoice not found');
        if (inv.status !== 'issued')
            throw conflict(`Cannot pay a ${inv.status} invoice`);
        if (date < inv.issue_date)
            throw bad('paid_date cannot be before the invoice issue date');
        const paid = (await client.query('SELECT COALESCE(SUM(amount_cents),0) AS s FROM payments WHERE invoice_id=$1', [id])).rows[0].s;
        const balance = inv.total_cents - paid;
        const amount = p.amount_cents;
        if (amount > balance)
            throw conflict(`Payment exceeds balance (balance is ${balance} piasters)`);
        await client.query('INSERT INTO payments(invoice_id, amount_cents, paid_date, method, reference) VALUES ($1,$2,$3,$4,$5)', [id, amount, date, p.method ?? 'bank_transfer', p.reference ?? null]);
        await client.query('COMMIT');
    }
    catch (e) {
        await client.query('ROLLBACK');
        throw e;
    }
    finally {
        client.release();
    }
    return getInvoice(pool, id);
}
export function paymentState(inv, asOf) {
    if (inv.status === 'draft' || inv.status === 'void')
        return inv.status;
    if (inv.balance_cents === 0)
        return 'paid';
    if (inv.due_date < asOf)
        return inv.paid_cents > 0 ? 'partial_overdue' : 'overdue';
    return inv.paid_cents > 0 ? 'partial' : 'open';
}
export async function getInvoice(pool, id, asOf = today()) {
    const { rows } = await pool.query(`SELECT i.*, c.name AS customer_name, c.tax_id AS customer_tax_id, c.address AS customer_address,
            COALESCE((SELECT SUM(amount_cents) FROM payments p WHERE p.invoice_id=i.id),0) AS paid_cents
     FROM invoices i JOIN customers c ON c.id=i.customer_id WHERE i.id=$1`, [id]);
    const inv = rows[0];
    if (!inv)
        throw notFound('Invoice not found');
    inv.balance_cents = inv.status === 'issued' ? inv.total_cents - inv.paid_cents : 0;
    inv.items = (await pool.query('SELECT description, qty, unit_price_cents FROM invoice_items WHERE invoice_id=$1 ORDER BY position', [id])).rows;
    inv.payments = (await pool.query('SELECT id, amount_cents, paid_date, method, reference FROM payments WHERE invoice_id=$1 ORDER BY paid_date, id', [id])).rows;
    inv.payment_state = paymentState(inv, asOf);
    return inv;
}
const INVOICE_FILTER = `WHERE ($1::text IS NULL OR i.status=$1) AND ($2::int IS NULL OR i.customer_id=$2)`;
// One pass instead of one subquery per row: payments are summed once in a grouped
// join, so the list stays linear as invoices and payments grow.
export async function listInvoices(pool, { status, customer_id, limit = null, offset = 0 } = {}, asOf = today()) {
    const { rows } = await pool.query(`SELECT i.id, i.number, i.status, i.issue_date, i.due_date, i.total_cents, i.is_example,
            c.name AS customer_name, i.customer_id,
            COALESCE(p.paid_cents,0) AS paid_cents
     FROM invoices i
     JOIN customers c ON c.id=i.customer_id
     LEFT JOIN (SELECT invoice_id, SUM(amount_cents) AS paid_cents FROM payments GROUP BY invoice_id) p
            ON p.invoice_id = i.id
     ${INVOICE_FILTER}
     ORDER BY i.issue_date DESC, i.id DESC
     LIMIT $3 OFFSET $4`, [status ?? null, customer_id ?? null, limit, offset]);
    return rows.map((r) => {
        r.balance_cents = r.status === 'issued' ? r.total_cents - r.paid_cents : 0;
        r.payment_state = paymentState(r, asOf);
        return r;
    });
}
// Total for the current filter, so a paged list can say how much it is out of.
export async function countInvoices(pool, { status, customer_id } = {}) {
    const { rows } = await pool.query(`SELECT count(*)::int AS total FROM invoices i ${INVOICE_FILTER}`, [status ?? null, customer_id ?? null]);
    return rows[0].total;
}
export const BUCKETS = ['current', '1-30', '31-60', '61-90', '90+'];
export function bucketFor(daysOverdue) {
    if (daysOverdue <= 0)
        return 'current';
    if (daysOverdue <= 30)
        return '1-30';
    if (daysOverdue <= 60)
        return '31-60';
    if (daysOverdue <= 90)
        return '61-90';
    return '90+';
}
// Accounts-receivable aging. Only issued invoices with a balance > 0 appear.
// Payments dated after asOf are ignored, so you can run the report for a past date.
export async function agingReport(pool, asOf = today()) {
    if (!isDate(asOf))
        throw bad('as_of must be YYYY-MM-DD');
    const { rows } = await pool.query(`SELECT i.id, i.number, i.customer_id, c.name AS customer_name, i.issue_date, i.due_date, i.total_cents,
            COALESCE((SELECT SUM(amount_cents) FROM payments p WHERE p.invoice_id=i.id AND p.paid_date <= $1::date),0) AS paid_cents,
            ($1::date - i.due_date) AS days_overdue
     FROM invoices i JOIN customers c ON c.id=i.customer_id
     WHERE i.status='issued' AND i.issue_date <= $1::date
     ORDER BY c.name, i.due_date`, [asOf]);
    const empty = () => Object.fromEntries(BUCKETS.map((b) => [b, 0]));
    const customers = new Map();
    const totals = { ...empty(), total: 0 };
    for (const r of rows) {
        const balance = r.total_cents - r.paid_cents;
        if (balance <= 0)
            continue;
        const bucket = bucketFor(r.days_overdue);
        if (!customers.has(r.customer_id)) {
            customers.set(r.customer_id, {
                customer_id: r.customer_id,
                customer_name: r.customer_name,
                buckets: empty(),
                total_cents: 0,
                max_days_overdue: 0,
                invoices: [],
            });
        }
        const c = customers.get(r.customer_id);
        c.buckets[bucket] += balance;
        c.total_cents += balance;
        c.max_days_overdue = Math.max(c.max_days_overdue, r.days_overdue);
        c.invoices.push({
            id: r.id,
            number: r.number,
            due_date: r.due_date,
            days_overdue: Math.max(r.days_overdue, 0),
            balance_cents: balance,
            bucket,
        });
        totals[bucket] += balance;
        totals.total += balance;
    }
    return {
        as_of: asOf,
        buckets: BUCKETS,
        customers: [...customers.values()].sort((a, b) => b.total_cents - a.total_cents),
        totals,
    };
}
