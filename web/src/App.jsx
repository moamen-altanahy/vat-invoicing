import React, { useEffect, useState, useCallback } from 'react';

const money = (c) => (c / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const toCents = (s) => {
  const v = String(s).trim();
  if (!/^\d+(\.\d{1,2})?$/.test(v)) throw new Error(`Invalid amount "${s}" (use e.g. 1250 or 1250.50)`);
  const [i, d = ''] = v.split('.');
  return Number(i) * 100 + Number(d.padEnd(2, '0'));
};
const today = () => new Date().toISOString().slice(0, 10);
// same integer arithmetic the server uses, so the preview never disagrees with the saved invoice
const roundDiv = (a, b, c) => Math.floor((a * b * 2 + c) / (c * 2));
const previewTotals = (items) => {
  let net = 0;
  for (const it of items) {
    const q = Math.round(Number(it.qty || 0) * 1000);
    if (!(q > 0)) return null;
    net += roundDiv(q, toCents(it.price || '0'), 1000);
  }
  const vat = roundDiv(net, 14, 100);
  return { net, vat, total: net + vat };
};

async function api(path, opts = {}) {
  const r = await fetch('/api' + path, { ...opts, headers: { 'content-type': 'application/json' }, body: opts.body ? JSON.stringify(opts.body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `Request failed (${r.status})`);
  return j;
}
function useHash() {
  const [h, setH] = useState(location.hash || '#/');
  useEffect(() => { const f = () => setH(location.hash || '#/'); addEventListener('hashchange', f); return () => removeEventListener('hashchange', f); }, []);
  return h;
}
const Err = ({ e }) => (e ? <div className="err">{e}</div> : null);
const State = ({ s }) => <span className={`pill ${s}`}>{s.replace('_', ' ')}</span>;
const Example = () => <span className="example" title="Record created by the seed script, not a real invoice">EXAMPLE</span>;

function Invoices() {
  const [rows, setRows] = useState([]); const [status, setStatus] = useState(''); const [err, setErr] = useState('');
  useEffect(() => { api('/invoices' + (status ? `?status=${status}` : '')).then(setRows).catch((e) => setErr(e.message)); }, [status]);
  return (<div><h2>Invoices</h2><Err e={err} />
    <div className="row"><select value={status} onChange={(e) => setStatus(e.target.value)}><option value="">All</option><option value="draft">Draft</option><option value="issued">Issued</option><option value="void">Void</option></select>
      <a href="#/new"><button>New invoice</button></a></div>
    <table className="resp"><thead><tr><th>No.</th><th>Customer</th><th>Due</th><th className="n">Total</th><th className="n">Balance</th><th>State</th></tr></thead>
      <tbody>{rows.map((r) => (<tr key={r.id}><td data-l="No." className="nowrap"><a href={`#/invoice/${r.id}`}>{r.number || `Draft #${r.id}`}</a>{r.is_example && <Example />}</td>
        <td data-l="Customer">{r.customer_name}</td><td data-l="Due">{r.due_date}</td><td data-l="Total" className="n">{money(r.total_cents)}</td><td data-l="Balance" className="n">{money(r.balance_cents)}</td><td data-l="State"><State s={r.payment_state} /></td></tr>))}</tbody></table></div>);
}

function Detail({ id }) {
  const [inv, setInv] = useState(null); const [err, setErr] = useState('');
  const [amt, setAmt] = useState(''); const [date, setDate] = useState(today());
  const load = useCallback(() => api(`/invoices/${id}`).then(setInv).catch((e) => setErr(e.message)), [id]);
  useEffect(() => { load(); }, [load]);
  const act = async (fn) => { setErr(''); try { await fn(); await load(); } catch (e) { setErr(e.message); } };
  if (!inv) return <div><Err e={err} />Loading…</div>;
  const del = async () => {
    if (!confirm('Delete this draft? It has no number and no payments, so nothing is lost.')) return;
    setErr(''); try { await api(`/invoices/${id}`, { method: 'DELETE' }); location.hash = '#/'; } catch (e) { setErr(e.message); }
  };
  return (<div><h2>{inv.number || `Draft #${inv.id}`} {inv.is_example && <Example />} <State s={inv.payment_state} /></h2><Err e={err} />
    <div className="card"><b>{inv.customer_name}</b><br />Issued {inv.issue_date}, due {inv.due_date}{inv.notes ? <div className="muted">Notes: {inv.notes}</div> : null}</div>
    <table><thead><tr><th>Description</th><th className="n">Qty</th><th className="n">Unit price</th><th className="n">Net</th></tr></thead>
      <tbody>{inv.items.map((it, i) => <tr key={i}><td>{it.description}</td><td className="n">{Number(it.qty)}</td><td className="n">{money(it.unit_price_cents)}</td><td className="n">{money(roundDiv(Math.round(Number(it.qty) * 1000), it.unit_price_cents, 1000))}</td></tr>)}</tbody></table>
    <div className="card"><div>Subtotal: {money(inv.subtotal_cents)}</div><div>VAT {inv.vat_rate_percent}%: {money(inv.vat_cents)}</div>
      <div><b>Total: {money(inv.total_cents)} EGP</b></div><div>Paid: {money(inv.paid_cents)}</div><div><b>Balance: {money(inv.balance_cents)}</b></div></div>
    {inv.payments.length > 0 && (<div className="card"><b>Payments</b>{inv.payments.map((p) => <div key={p.id}>{p.paid_date}: {money(p.amount_cents)} ({p.method})</div>)}</div>)}
    <div className="row">
      {inv.status === 'draft' && <a href={`#/edit/${id}`}><button>Edit draft</button></a>}
      {inv.status === 'draft' && <button onClick={() => act(() => api(`/invoices/${id}/issue`, { method: 'POST' }))}>Issue invoice</button>}
      {inv.status !== 'draft' && <a href={`/api/invoices/${id}/pdf`} target="_blank" rel="noreferrer"><button className="sec">Open PDF</button></a>}
      {inv.status === 'issued' && inv.paid_cents === 0 && <button className="danger" onClick={() => act(() => api(`/invoices/${id}/void`, { method: 'POST' }))}>Void</button>}
      {inv.status === 'draft' && <button className="danger" onClick={del}>Delete draft</button>}
    </div>
    {inv.status === 'issued' && inv.balance_cents > 0 && (<div className="card"><b>Record payment</b><div className="row">
      <input placeholder="Amount EGP" value={amt} onChange={(e) => setAmt(e.target.value)} /><input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
      <button onClick={() => act(async () => { await api(`/invoices/${id}/payments`, { method: 'POST', body: { amount_cents: toCents(amt), paid_date: date } }); setAmt(''); })}>Add payment</button>
      <button className="sec" onClick={() => setAmt((inv.balance_cents / 100).toFixed(2))}>Full balance</button></div></div>)}
  </div>);
}

function ItemRows({ items, setItems }) {
  const set = (i, k, v) => setItems(items.map((it, j) => (j === i ? { ...it, [k]: v } : it)));
  return (<>
    {items.map((it, i) => (<div className="row" key={i}>
      <input style={{ flex: 3 }} placeholder="Description" value={it.description} onChange={(e) => set(i, 'description', e.target.value)} />
      <input style={{ width: 70 }} placeholder="Qty" value={it.qty} onChange={(e) => set(i, 'qty', e.target.value)} />
      <input style={{ width: 110 }} placeholder="Unit price" value={it.price} onChange={(e) => set(i, 'price', e.target.value)} />
      {items.length > 1 && <button className="sec" onClick={() => setItems(items.filter((_, j) => j !== i))}>x</button>}</div>))}
    <button className="sec" onClick={() => setItems([...items, { description: '', qty: '1', price: '' }])}>+ line</button>
  </>);
}
const Preview = ({ items }) => {
  let t = null;
  try { t = previewTotals(items); } catch { t = null; }
  if (!t) return null;
  return <p>Net {money(t.net)} + VAT 14% {money(t.vat)} = <b>{money(t.total)} EGP</b></p>;
};

function NewInvoice() {
  const [customers, setCustomers] = useState([]); const [cid, setCid] = useState(''); const [err, setErr] = useState('');
  const [items, setItems] = useState([{ description: '', qty: '1', price: '' }]); const [issue, setIssue] = useState(today());
  const [notes, setNotes] = useState(''); const [newName, setNewName] = useState('');
  const loadC = () => api('/customers').then((c) => { setCustomers(c); if (!cid && c[0]) setCid(String(c[0].id)); });
  useEffect(() => { loadC().catch((e) => setErr(e.message)); }, []);
  const save = async () => { setErr(''); try {
    const inv = await api('/invoices', { method: 'POST', body: { customer_id: Number(cid), issue_date: issue, notes, items: items.map((it) => ({ description: it.description, qty: Number(it.qty), unit_price_cents: toCents(it.price) })) } });
    location.hash = `#/invoice/${inv.id}`; } catch (e) { setErr(e.message); } };
  return (<div><h2>New invoice</h2><Err e={err} />
    <div className="card"><div className="row"><select value={cid} onChange={(e) => setCid(e.target.value)}>{customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
      <input placeholder="Or add customer name" value={newName} onChange={(e) => setNewName(e.target.value)} />
      <button className="sec" onClick={async () => { try { const c = await api('/customers', { method: 'POST', body: { name: newName } }); setNewName(''); await loadC(); setCid(String(c.id)); } catch (e) { setErr(e.message); } }}>Add</button></div>
      <div className="row">Issue date <input type="date" value={issue} onChange={(e) => setIssue(e.target.value)} /> (due date = issue date + customer payment terms)</div>
      <div className="row"><input style={{ flex: 1 }} placeholder="Notes (optional)" value={notes} onChange={(e) => setNotes(e.target.value)} /></div></div>
    <div className="card"><ItemRows items={items} setItems={setItems} /><Preview items={items} /></div>
    <button onClick={save}>Save as draft</button></div>);
}

function EditDraft({ id }) {
  const [inv, setInv] = useState(null); const [items, setItems] = useState([]); const [issue, setIssue] = useState('');
  const [notes, setNotes] = useState(''); const [err, setErr] = useState('');
  useEffect(() => {
    api(`/invoices/${id}`).then((v) => {
      setInv(v); setIssue(v.issue_date); setNotes(v.notes || '');
      setItems(v.items.map((it) => ({ description: it.description, qty: String(Number(it.qty)), price: (it.unit_price_cents / 100).toFixed(2) })));
    }).catch((e) => setErr(e.message));
  }, [id]);
  if (!inv) return <div><Err e={err} />Loading…</div>;
  if (inv.status !== 'draft') return <div><h2>Edit invoice</h2><Err e="Only a draft can be edited. This invoice is already issued." /><a href={`#/invoice/${id}`}>Back to the invoice</a></div>;
  const save = async () => { setErr(''); try {
    await api(`/invoices/${id}`, { method: 'PUT', body: { issue_date: issue, notes, items: items.map((it) => ({ description: it.description, qty: Number(it.qty), unit_price_cents: toCents(it.price) })) } });
    location.hash = `#/invoice/${id}`; } catch (e) { setErr(e.message); } };
  return (<div><h2>Edit draft #{id}</h2><Err e={err} />
    <div className="card"><b>{inv.customer_name}</b>
      <div className="row">Issue date <input type="date" value={issue} onChange={(e) => setIssue(e.target.value)} /> due {inv.due_date}</div>
      <div className="row"><input style={{ flex: 1 }} placeholder="Notes (optional)" value={notes} onChange={(e) => setNotes(e.target.value)} /></div></div>
    <div className="card"><ItemRows items={items} setItems={setItems} /><Preview items={items} /></div>
    <div className="row"><button onClick={save}>Save changes</button><a href={`#/invoice/${id}`}><button className="sec">Cancel</button></a></div></div>);
}

const BUCKETS = ['current', '1-30', '31-60', '61-90', '90+'];
function Aging() {
  const [asOf, setAsOf] = useState(today()); const [rep, setRep] = useState(null); const [err, setErr] = useState('');
  useEffect(() => { api(`/reports/aging?as_of=${asOf}`).then(setRep).catch((e) => setErr(e.message)); }, [asOf]);
  return (<div><h2>Accounts receivable aging</h2><Err e={err} />
    <div className="row">As of <input type="date" value={asOf} onChange={(e) => e.target.value && setAsOf(e.target.value)} /></div>
    {rep && (rep.customers.length === 0 ? <div className="card">Nothing outstanding on this date.</div> : (<><div className="scroll"><table><thead><tr><th>Customer</th>{BUCKETS.map((b) => <th key={b} className="n">{b === 'current' ? 'Not due' : `${b} days`}</th>)}<th className="n">Total</th><th className="n">Worst (days)</th></tr></thead>
      <tbody>{rep.customers.map((c) => (<React.Fragment key={c.customer_id}><tr><td><b>{c.customer_name}</b></td>{BUCKETS.map((b) => <td key={b} className="n">{c.buckets[b] ? money(c.buckets[b]) : '-'}</td>)}<td className="n"><b>{money(c.total_cents)}</b></td><td className="n">{c.max_days_overdue > 0 ? c.max_days_overdue : '-'}</td></tr>
        {c.invoices.map((i) => (<tr key={i.id} className="sub"><td className="nowrap">&nbsp;&nbsp;<a href={`#/invoice/${i.id}`}>{i.number}</a> due {i.due_date}</td><td colSpan={5}>{i.days_overdue > 0 ? `${i.days_overdue} days overdue` : 'not due yet'}</td><td className="n">{money(i.balance_cents)}</td><td /></tr>))}</React.Fragment>))}
        <tr><td><b>Total</b></td>{BUCKETS.map((b) => <td key={b} className="n"><b>{money(rep.totals[b])}</b></td>)}<td className="n"><b>{money(rep.totals.total)}</b></td><td /></tr></tbody></table></div>
      <div className="mob">
        {rep.customers.map((c) => (<div className="acard" key={c.customer_id}>
          <div className="ahead"><b>{c.customer_name}</b><span>{money(c.total_cents)}</span></div>
          {BUCKETS.filter((b) => c.buckets[b]).map((b) => (<div className="brow" key={b}><span>{b === 'current' ? 'Not due' : `${b} days`}</span><span>{money(c.buckets[b])}</span></div>))}
          <div className="worst">{c.max_days_overdue > 0 ? `${c.max_days_overdue} days overdue` : 'not due yet'}</div>
          {c.invoices.map((i) => (<div className="iline" key={i.id}><a href={`#/invoice/${i.id}`}>{i.number}</a><span>{i.days_overdue > 0 ? `${i.days_overdue}d` : 'not due'}</span><span>{money(i.balance_cents)}</span></div>))}
        </div>))}
        <div className="acard total"><div className="ahead"><b>Total</b><span>{money(rep.totals.total)}</span></div>
          {BUCKETS.filter((b) => rep.totals[b]).map((b) => (<div className="brow" key={b}><span>{b === 'current' ? 'Not due' : `${b} days`}</span><span>{money(rep.totals[b])}</span></div>))}</div>
      </div></>))}</div>);
}

export default function App() {
  const h = useHash();
  const m = h.match(/^#\/invoice\/(\d+)/);
  const e = h.match(/^#\/edit\/(\d+)/);
  const page = m ? <Detail id={m[1]} key={m[1]} /> : e ? <EditDraft id={e[1]} key={e[1]} /> : h === '#/new' ? <NewInvoice /> : h === '#/aging' ? <Aging /> : <Invoices />;
  return (<><header><h1>VAT Invoicing</h1><a href="#/" className={h === '#/' ? 'on' : ''}>Invoices</a><a href="#/new" className={h === '#/new' ? 'on' : ''}>New</a><a href="#/aging" className={h === '#/aging' ? 'on' : ''}>Aging report</a></header>
    <main><p className="note">14% VAT, invoices in EGP, partial payments and an accounts-receivable aging report. The starting records are fictional and marked EXAMPLE; anything you add here is saved.</p>{page}</main></>);
}
