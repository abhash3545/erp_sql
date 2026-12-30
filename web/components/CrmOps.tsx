'use client';
import { useState } from 'react';
import { api } from '@/lib/api';
import { today } from '@/lib/format';
import { useMe } from './AuthContext';
import { can } from '@/lib/roles';
import { ExportBar } from './ExportBar';
import { Grid, Notice, Select, TextField, money, useLoad, useOptions } from './opsui';

/** Reads CSV text, including quoted cells and line breaks inside quotes. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = []; let row: string[] = []; let cell = ''; let q = false;
  const t = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (q) { if (c === '"') { if (t[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && t[i + 1] === '\n') i++; row.push(cell); if (row.some((x) => x.trim())) rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  row.push(cell); if (row.some((x) => x.trim())) rows.push(row);
  return rows;
}
const COLUMNS = ['name', 'businessName', 'mobile', 'address', 'district', 'stateCode', 'category', 'contactPerson', 'email', 'gstin', 'territory', 'executiveCode'];

export function CustomerImport() {
  const [rows, setRows] = useState<Record<string, string>[]>([]); const [file, setFile] = useState('');
  const [result, setResult] = useState<{ errors?: { row: number; message: string }[]; checked?: number; created?: number } | null>(null);
  const [error, setError] = useState(''); const [busy, setBusy] = useState(false);

  async function pick(f: File | undefined) {
    setResult(null); setError(''); setRows([]); if (!f) return;
    if (!/\.csv$/i.test(f.name)) { setError('Save your Excel sheet as CSV first (File, Save As, CSV), then choose it here.'); return; }
    const all = parseCsv(await f.text()); const [head, ...body] = all;
    if (!head) { setError('The file is empty'); return; }
    const keys = head.map((h) => { const k = h.trim().toLowerCase().replace(/[^a-z]/g, ''); return COLUMNS.find((c) => c.toLowerCase() === k) ?? ''; });
    if (!keys.includes('name') || !keys.includes('mobile')) { setError('The first row must be the column names. Download the template to see them.'); return; }
    setFile(f.name); setRows(body.map((r) => Object.fromEntries(keys.map((k, i) => [k, (r[i] ?? '').trim()]).filter(([k]) => k))));
  }
  async function send(dryRun: boolean) {
    setBusy(true); setError(''); setResult(null);
    try { setResult(await api('/crm/import', 'POST', { dryRun, rows })); if (!dryRun) setRows([]); }
    catch (e) { const err = e as Error & { errors?: { row: number; message: string }[] }; setError(err.message); }
    setBusy(false);
  }
  const template = () => { const url = URL.createObjectURL(new Blob([`${COLUMNS.join(',')}\r\nRam Kumar,Kumar Feeds,9876543210,Main road,Lucknow,09,Dealer,,,,North,\r\n`], { type: 'text/csv' })); Object.assign(document.createElement('a'), { href: url, download: 'customer-import-template.csv' }).click(); URL.revokeObjectURL(url); };
  return (
    <div className="space-y-3">
      <div className="card space-y-3">
        <p className="text-sm text-stone-700">Add many customers at once. Nothing is saved unless every row is correct, so you can check first and fix the sheet. Category can be Dealer, Distributor, Farmer or Retailer. <code>executiveCode</code> is the employee ID of the sales executive.</p>
        <div className="flex flex-wrap items-center gap-3">
          <button className="btn-quiet" onClick={template}>Download template</button>
          <input type="file" accept=".csv,text/csv" aria-label="CSV file" onChange={(e) => pick(e.target.files?.[0])} />
        </div>
        {rows.length > 0 && <div className="flex flex-wrap items-center gap-3"><span className="text-sm">{file}: {rows.length} rows read</span>
          <button className="btn-quiet" disabled={busy} onClick={() => send(true)}>Check only</button><button className="btn" disabled={busy} onClick={() => send(false)}>Import customers</button></div>}
      </div>
      <Notice error={error} ok={result && !result.errors?.length ? (result.created ? `Imported ${result.created} customers.` : `All ${result.checked ?? rows.length} rows are valid.`) : ''} />
      {result?.errors && result.errors.length > 0 && <Grid head={['Row', 'Problem']} rows={result.errors.map((e) => [e.row, e.message])} />}
    </div>
  );
}

type Addr = { id: string; label: string; address: string; district: string; stateCode: string; contactName: string; mobile: string; isDefault: boolean; isActive: boolean };
export function CustomerAddresses() {
  const me = useMe(); const customers = useOptions('/customers', (r) => `${r.code} ${r.businessName}`);
  const [cid, setCid] = useState(''); const { data, error, load, setError } = useLoad<Addr[]>(cid ? `/crm/customers/${cid}/addresses` : null, []);
  const blank = { label: '', address: '', district: '', stateCode: '09', contactName: '', mobile: '' }; const [f, setF] = useState(blank); const [ok, setOk] = useState('');
  async function add(e: React.FormEvent) {
    e.preventDefault(); setError(''); setOk('');
    try { await api(`/crm/customers/${cid}/addresses`, 'POST', Object.fromEntries(Object.entries(f).filter(([, v]) => v))); setF(blank); setOk('Address added'); await load(); } catch (x) { setError((x as Error).message); }
  }
  async function patch(a: Addr, body: object) { setError(''); try { await api(`/crm/addresses/${a.id}`, 'PATCH', body); await load(); } catch (x) { setError((x as Error).message); } }
  return (
    <div className="space-y-3">
      <div className="max-w-md"><Select label="Customer" value={cid} onChange={setCid} options={customers} /></div>
      <Notice error={error} ok={ok} />
      {cid && <>
        {can(me, 'customers.edit') && <form onSubmit={add} className="card grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <TextField label="Name (e.g. Farm 2)" required value={f.label} onChange={(v) => setF({ ...f, label: v })} /><TextField label="Address" required value={f.address} onChange={(v) => setF({ ...f, address: v })} />
          <TextField label="District" value={f.district} onChange={(v) => setF({ ...f, district: v })} /><TextField label="GST state code" required value={f.stateCode} onChange={(v) => setF({ ...f, stateCode: v })} />
          <TextField label="Contact person" value={f.contactName} onChange={(v) => setF({ ...f, contactName: v })} /><TextField label="Mobile" type="tel" value={f.mobile} onChange={(v) => setF({ ...f, mobile: v })} />
          <div className="col-span-full"><button className="btn">Add address</button></div></form>}
        <Grid head={['Name', 'Address', 'District', 'State', 'Contact', '']} empty="No extra shipping addresses yet" rows={data.map((a) => [<span key="l">{a.label}{a.isDefault && <span className="ml-2 pill pill-ok">Default</span>}{!a.isActive && <span className="ml-2 pill pill-quiet">Inactive</span>}</span>, a.address, a.district, a.stateCode, `${a.contactName} ${a.mobile}`.trim(),
          can(me, 'customers.edit') && <span key="a" className="flex gap-3">{!a.isDefault && <button className="font-semibold text-emerald-800 hover:underline" onClick={() => patch(a, { isDefault: true })}>Make default</button>}<button className="font-semibold text-emerald-800 hover:underline" onClick={() => patch(a, { isActive: !a.isActive })}>{a.isActive ? 'Deactivate' : 'Activate'}</button></span>])} />
        <p className="text-sm text-stone-600">Saved addresses are kept on the customer record. They are not yet picked up on orders or invoices.</p>
      </>}
    </div>
  );
}

type Task = { id: string; title: string; customer: string; assignedTo: string; due: string; notes: string; status: string };
export function Tasks() {
  const me = useMe(); const lead = can(me, 'team.create');
  const [scope, setScope] = useState<'mine' | 'all'>('mine');
  const { data, error, load, setError } = useLoad<Task[]>(`/crm/tasks?scope=${scope}`, []);
  const customers = useOptions('/customers', (r) => `${r.code} ${r.businessName}`); const staff = useOptions('/customers/executives', (r) => r.name);
  const [f, setF] = useState({ title: '', dueDate: today(), customerId: '', assignedTo: '', notes: '' }); const [ok, setOk] = useState('');
  async function add(e: React.FormEvent) {
    e.preventDefault(); setError(''); setOk('');
    try { await api('/crm/tasks', 'POST', Object.fromEntries(Object.entries(f).filter(([, v]) => v))); setF({ ...f, title: '', notes: '' }); setOk('Task added'); await load(); } catch (x) { setError((x as Error).message); }
  }
  async function done(id: string) { setError(''); try { await api(`/crm/tasks/${id}/done`, 'POST', {}); await load(); } catch (x) { setError((x as Error).message); } }
  const tone = (s: string) => (s === 'Overdue' ? 'font-semibold text-red-700' : s === 'Due today' ? 'font-semibold text-maize-700' : '');
  return (
    <div className="space-y-3">
      {lead && <div className="flex gap-2"><button className={`chip ${scope === 'mine' ? 'chip-on' : ''}`} onClick={() => setScope('mine')}>My tasks</button><button className={`chip ${scope === 'all' ? 'chip-on' : ''}`} onClick={() => setScope('all')}>Everyone’s tasks</button></div>}
      <form onSubmit={add} className="card grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <TextField label="Task (call, collect payment, visit…)" required value={f.title} onChange={(v) => setF({ ...f, title: v })} /><TextField label="Due date" type="date" required value={f.dueDate} onChange={(v) => setF({ ...f, dueDate: v })} />
        <Select label="Customer" none="None" value={f.customerId} onChange={(v) => setF({ ...f, customerId: v })} options={customers} />
        {lead && <Select label="Give to" none="Myself" value={f.assignedTo} onChange={(v) => setF({ ...f, assignedTo: v })} options={staff} />}
        <TextField label="Notes" value={f.notes} onChange={(v) => setF({ ...f, notes: v })} />
        <div className="flex items-end"><button className="btn">Add task</button></div>
      </form>
      <Notice error={error} ok={ok} />
      <Grid head={['Due', 'Task', 'Customer', 'Assigned to', 'Status', '']} empty="No open tasks" rows={data.map((t) => [t.due, <span key="t">{t.title}{t.notes && <span className="block text-xs text-stone-500">{t.notes}</span>}</span>, t.customer || '—', t.assignedTo, <span key="s" className={tone(t.status)}>{t.status}</span>, <button key="d" className="font-semibold text-emerald-800 hover:underline" onClick={() => done(t.id)}>Mark done</button>])} />
    </div>
  );
}

type Scheme = { id: string; name: string; from: string; to: string; category: string; isActive: boolean; summary: string; slabs: { threshold: number; value: number }[] };
type Progress = { customerId: string; code: string; customer: string; bags: number; sales: number; slab: number | null; rebate: number; status: string };
export function Rebates() {
  const me = useMe();
  const { data, error, load, setError } = useLoad<Scheme[]>('/rebates/schemes', []);
  const blank = { name: '', fromDate: today().slice(0, 8) + '01', toDate: today(), basis: 'BAGS', mode: 'PER_BAG', applies: 'ALL', category: '' };
  const [f, setF] = useState(blank); const [slabs, setSlabs] = useState([{ threshold: '', value: '' }]); const [ok, setOk] = useState(''); const [show, setShow] = useState(false);
  const [open, setOpen] = useState<Scheme | null>(null); const [prog, setProg] = useState<Progress[]>([]); const [date, setDate] = useState(today());
  async function create(e: React.FormEvent) {
    e.preventDefault(); setError(''); setOk('');
    try { await api('/rebates/schemes', 'POST', { ...f, category: f.category || undefined, slabs: slabs.map((s) => ({ threshold: Number(s.threshold), value: Number(s.value) })) }); setOk('Scheme created'); setShow(false); setF(blank); setSlabs([{ threshold: '', value: '' }]); await load(); } catch (x) { setError((x as Error).message); }
  }
  async function look(s: Scheme) { setError(''); setOpen(s); try { setProg(await api<Progress[]>(`/rebates/schemes/${s.id}/progress`)); } catch (x) { setError((x as Error).message); } }
  async function settle() {
    if (!open || !window.confirm('Settle all customers marked "To settle"? A credit is posted to each customer’s account and cannot be repeated.')) return;
    setError(''); setOk('');
    try { const r = await api<{ settled: number; total: number }>(`/rebates/schemes/${open.id}/settle`, 'POST', { date }); setOk(`Settled ${r.settled} customers, ${money(r.total)} in all`); await look(open); } catch (x) { setError((x as Error).message); }
  }
  const unit = f.basis === 'BAGS' ? 'bags' : '₹ of sales';
  return (
    <div className="space-y-3">
      <p className="text-sm text-stone-600">Customers buy at the normal rate. When a customer’s purchases in the period cross a threshold, they earn a rebate, settled once as a credit on their account after the period ends. Invoices never show the rebate.</p>
      {can(me, 'pricing.create') && <button className="btn" onClick={() => setShow(!show)}>{show ? 'Close' : 'New rebate scheme'}</button>}
      <Notice error={error} ok={ok} />
      {show && <form onSubmit={create} className="card grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <TextField label="Scheme name" required value={f.name} onChange={(v) => setF({ ...f, name: v })} />
        <TextField label="From" type="date" required value={f.fromDate} onChange={(v) => setF({ ...f, fromDate: v })} /><TextField label="To" type="date" required value={f.toDate} onChange={(v) => setF({ ...f, toDate: v })} />
        <Select label="Threshold is measured in" value={f.basis} onChange={(v) => setF({ ...f, basis: v })} options={[{ value: 'BAGS', label: 'Bags bought' }, { value: 'AMOUNT', label: 'Rupees bought (before GST)' }]} />
        <Select label="Rebate is given as" value={f.mode} onChange={(v) => setF({ ...f, mode: v })} options={[{ value: 'PER_BAG', label: '₹ per bag' }, { value: 'PERCENT', label: 'Percent of sales' }]} />
        <Select label="Rebate applies to" value={f.applies} onChange={(v) => setF({ ...f, applies: v })} options={[{ value: 'ALL', label: 'Everything bought in the period' }, { value: 'ABOVE', label: 'Only what is above the threshold' }]} />
        <Select label="Only for category" none="All customers" value={f.category} onChange={(v) => setF({ ...f, category: v })} options={[{ value: 'DEALER', label: 'Dealer' }, { value: 'DISTRIBUTOR', label: 'Distributor' }, { value: 'FARMER', label: 'Poultry farmer' }, { value: 'RETAILER', label: 'Retailer' }]} />
        <div className="col-span-full space-y-2"><p className="label">Slabs (the highest slab reached decides the rate)</p>
          {slabs.map((s, i) => <div key={i} className="flex flex-wrap items-end gap-3"><TextField label={`From (${unit})`} type="number" required value={s.threshold} onChange={(v) => setSlabs(slabs.map((x, j) => (j === i ? { ...x, threshold: v } : x)))} />
            <TextField label={f.mode === 'PER_BAG' ? 'Rebate (₹ per bag)' : 'Rebate (%)'} type="number" required value={s.value} onChange={(v) => setSlabs(slabs.map((x, j) => (j === i ? { ...x, value: v } : x)))} />
            {slabs.length > 1 && <button type="button" className="btn-quiet" onClick={() => setSlabs(slabs.filter((_, j) => j !== i))}>Remove</button>}</div>)}
          {slabs.length < 10 && <button type="button" className="btn-quiet" onClick={() => setSlabs([...slabs, { threshold: '', value: '' }])}>Add slab</button>}</div>
        <div className="col-span-full"><button className="btn">Create scheme</button></div></form>}
      <Grid head={['Scheme', 'Period', 'Customers', 'Rule', '']} empty="No schemes yet" rows={data.map((s) => [s.name, `${s.from} to ${s.to}`, s.category || 'All', s.summary, <button key="o" className="font-semibold text-emerald-800 hover:underline" onClick={() => look(s)}>Progress</button>])} />
      {open && <section className="space-y-3"><div className="flex flex-wrap items-end justify-between gap-3"><h2 className="font-semibold">{open.name}: progress</h2>
        <div className="flex flex-wrap items-end gap-3">{can(me, 'accounts.approve') && <><TextField label="Settle on" type="date" value={date} onChange={setDate} /><button className="btn" onClick={settle}>Settle rebates</button></>}
          <ExportBar name={`rebate-${open.name}`} header={['ID', 'Customer', 'Bags', 'Sales', 'Rebate', 'Status']} rows={prog.map((p) => [p.code, p.customer, p.bags, p.sales, p.rebate, p.status])} /></div></div>
        <Grid head={['ID', 'Customer', 'Bags', 'Sales', 'Rebate', 'Status']} empty="No sales in this period" rows={prog.map((p) => [p.code, p.customer, p.bags, money(p.sales), money(p.rebate), p.status])} /></section>}
    </div>
  );
}

type Reminder = { customer: string; mobile: string; overdue: number; balance: number; text: string; whatsapp: string; sms: string };
export function Reminders() {
  const { data, error } = useLoad<Reminder[]>('/reports/reminders', []);
  return (
    <div className="space-y-3">
      <p className="text-sm text-stone-600">Customers with overdue payments. The buttons open WhatsApp or your messages app with the text ready. You press send, nothing is sent automatically.</p>
      <div className="flex justify-end"><ExportBar name="payment-reminders" header={['Customer', 'Mobile', 'Overdue', 'Total outstanding']} rows={data.map((r) => [r.customer, r.mobile, r.overdue, r.balance])} /></div>
      <Notice error={error} />
      <Grid head={['Customer', 'Mobile', 'Overdue', 'Total owed', 'Send']} empty="Nobody is overdue" rows={data.map((r) => [r.customer, r.mobile, money(r.overdue), money(r.balance),
        <span key="s" className="flex gap-3"><a className="font-semibold text-emerald-800 hover:underline" href={r.whatsapp} target="_blank" rel="noreferrer">WhatsApp</a><a className="font-semibold text-emerald-800 hover:underline" href={r.sms}>SMS</a></span>])} />
    </div>
  );
}
