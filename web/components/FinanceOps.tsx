'use client';
import { useState } from 'react';
import { api } from '@/lib/api';
import { today } from '@/lib/format';
import { useMe } from './AuthContext';
import { can } from '@/lib/roles';
import { ExportBar } from './ExportBar';
import { Grid, Notice, Select, TextField, money, useLoad, useOptions } from './opsui';

type Un = { statement: { id: string; date: string; description: string; moneyOut: number; moneyIn: number }[]; book: { id: string; date: string; voucher: string; narration: string; moneyOut: number; moneyIn: number }[] };
type Rec = { account: string; bookBalance: number; depositsInTransit: number; outstandingPayments: number; bankOnlyIn: number; bankOnlyOut: number; balanceAsPerBank: number; statementBalance: number | null; difference: number | null };


const MONTHS: Record<string, string> = { jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06', jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12' };
export function splitCsv(line: string) {
  const out: string[] = []; let cur = ''; let q = false;
  for (let i = 0; i < line.length; i++) { const c = line[i]; if (c === '"') { if (q && line[i + 1] === '"') { cur += '"'; i++; } else q = !q; } else if ((c === ',' || c === '\t') && !q) { out.push(cur.trim()); cur = ''; } else cur += c; }
  out.push(cur.trim()); return out;
}
function isoDate(v: string) {
  const t = v.trim(); let m = t.match(/^(\d{4})-(\d{2})-(\d{2})/); if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = t.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})/); if (m) return `${m[3]!.length === 2 ? `20${m[3]}` : m[3]}-${m[2]!.padStart(2, '0')}-${m[1]!.padStart(2, '0')}`;
  m = t.match(/^(\d{1,2})[ -]([A-Za-z]{3})[a-z]*[ -,]*(\d{2,4})/); if (m && MONTHS[m[2]!.toLowerCase()]) return `${m[3]!.length === 2 ? `20${m[3]}` : m[3]}-${MONTHS[m[2]!.toLowerCase()]}-${m[1]!.padStart(2, '0')}`;
  return '';
}
const amt = (v: string | undefined) => { const n = Number((v ?? '').replace(/[,₹\s]/g, '').replace(/(cr|dr)$/i, '')); return Number.isFinite(n) ? Math.abs(n) : 0; };
/** Reads a bank statement CSV (header row with date, description, debit/withdrawal, credit/deposit) into our paste format. */
export function parseStatementCsv(text: string): { lines: string[]; skipped: number } {
  const rows = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map(splitCsv);
  const hi = rows.findIndex((r) => r.some((c) => /date/i.test(c)) && r.some((c) => /(debit|withdraw|credit|deposit)/i.test(c)));
  if (hi < 0) return { lines: [], skipped: rows.length };
  const h = rows[hi]!.map((c) => c.toLowerCase());
  const find = (re: RegExp, not?: RegExp) => h.findIndex((c) => re.test(c) && !(not && not.test(c)));
  const di = find(/date/, /value/); const ni = find(/(narration|description|particular|remark|detail)/); const oi = find(/(debit|withdraw)/); const ii = find(/(credit|deposit)/);
  const lines: string[] = []; let skipped = 0;
  for (const r of rows.slice(hi + 1)) {
    const date = isoDate(r[di] ?? ''); const out = amt(r[oi]); const inn = amt(r[ii]);
    if (!date || (out > 0) === (inn > 0)) { skipped++; continue; }
    lines.push(`${date}, ${(r[ni] ?? '').replace(/,/g, ' ').slice(0, 300) || 'Bank entry'}, ${out || ''}, ${inn || ''}`);
  }
  return { lines, skipped };
}

export function BankRecon() {
  const me = useMe(); const write = can(me, 'accounts.create');
  const banks = useOptions('/accounting/accounts', (r) => (r.cashBank === 'Bank' ? `${r.code} ${r.name}` : ''));
  const bankList = banks.filter((b) => b.label);
  const others = useOptions('/accounting/accounts', (r) => (r.system === 'true' || r.type === 'ASSET' || r.type === 'LIABILITY' ? '' : `${r.code} ${r.name}`)).filter((o) => o.label);
  const [acc, setAcc] = useState(''); const [sb, setSb] = useState('');
  const un = useLoad<Un>(acc ? `/bank/unmatched?accountId=${acc}` : null, { statement: [], book: [] });
  const rec = useLoad<Rec | null>(acc ? `/bank/reconciliation?accountId=${acc}${sb ? `&statementBalance=${sb}` : ''}` : null, null);
  const [pickS, setPickS] = useState(''); const [pickB, setPickB] = useState(''); const [csv, setCsv] = useState(''); const [ok, setOk] = useState(''); const [error, setError] = useState('');
  const [bookFor, setBookFor] = useState(''); const [other, setOther] = useState('');
  const reload = () => Promise.all([un.load(), rec.load()]);
  const run = async (fn: () => Promise<unknown>, msg: string) => { setError(''); setOk(''); try { await fn(); setOk(msg); await reload(); } catch (e) { setError((e as Error).message); } };

  function importLines() {
    const lines = csv.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((l) => {
      const [date, description, out, inn] = l.split(',').map((x) => x.trim());
      return { date, description, moneyOut: Number(out || 0), moneyIn: Number(inn || 0) };
    });
    return run(async () => { const r = await api<{ added: number; skipped: number }>('/bank/statements', 'POST', { accountId: acc, lines }); setOk(`Added ${r.added}, skipped ${r.skipped} already imported`); setCsv(''); }, '').then(() => undefined);
  }
  const s = pickS ? un.data.statement.find((x) => x.id === pickS) : null; const b = pickB ? un.data.book.find((x) => x.id === pickB) : null;
  return (
    <div className="space-y-4">
      <div className="grid max-w-3xl gap-3 sm:grid-cols-2"><Select label="Bank account" value={acc} onChange={setAcc} options={bankList} />
        <TextField label="Closing balance on the bank statement (₹)" type="number" value={sb} onChange={setSb} /></div>
      <Notice error={error || un.error || rec.error} ok={ok} />
      {acc && rec.data && <section className="card grid gap-x-8 gap-y-1 text-sm sm:grid-cols-2">
        <p className="col-span-full font-semibold">Reconciliation: {rec.data.account}</p>
        <Row l="Balance in our books" v={rec.data.bookBalance} /><Row l="Less: received in books, not yet on statement" v={-rec.data.depositsInTransit} />
        <Row l="Add: paid in books, not yet on statement" v={rec.data.outstandingPayments} /><Row l="Add: on statement, not in books (credits)" v={rec.data.bankOnlyIn} />
        <Row l="Less: on statement, not in books (debits)" v={-rec.data.bankOnlyOut} /><Row l="Balance as per bank, worked out" v={rec.data.balanceAsPerBank} bold />
        {rec.data.difference !== null && <p className={`col-span-full mt-2 font-semibold ${rec.data.difference === 0 ? 'text-emerald-800' : 'text-red-700'}`}>{rec.data.difference === 0 ? 'Reconciled. Statement and books agree.' : `Difference of ${money(rec.data.difference)} against the statement balance you entered.`}</p>}
      </section>}
      {acc && write && <section className="card space-y-3"><h2 className="font-semibold">Import statement lines</h2>
        <p className="text-sm text-stone-600">Paste one line per transaction: <code>date, description, money out, money in</code> (leave one of the amounts empty). Lines already imported are skipped.</p>
        <label className="block"><span className="label">Or choose the CSV file from your bank</span><input type="file" accept=".csv,.txt" className="input" onChange={async (e) => { const f = e.target.files?.[0]; if (!f) return; const r = parseStatementCsv(await f.text()); setCsv(r.lines.join('\n')); setError(r.lines.length ? '' : 'No transactions found. The file needs a header row with date, description, debit and credit columns.'); setOk(r.lines.length ? `Read ${r.lines.length} lines${r.skipped ? ` (${r.skipped} rows skipped)` : ''}. Check them below, then import.` : ''); e.target.value = ''; }} /></label>
        <textarea className="input min-h-28 font-mono text-xs" aria-label="Statement lines" placeholder="2026-12-20, CHQ DEP 123456, , 5000" value={csv} onChange={(e) => setCsv(e.target.value)} />
        <div className="flex gap-2"><button className="btn" disabled={!csv.trim()} onClick={importLines}>Import lines</button>
          <button className="btn-quiet" onClick={() => run(async () => { const r = await api<{ matched: number }>('/bank/auto-match', 'POST', { accountId: acc }); setOk(`Matched ${r.matched} automatically`); }, '')}>Match automatically</button></div></section>}
      {acc && <div className="grid gap-4 lg:grid-cols-2">
        <section className="space-y-2"><h2 className="font-semibold">On the statement, not matched ({un.data.statement.length})</h2>
          <Grid head={['', 'Date', 'Description', 'Out', 'In']} empty="Nothing unmatched" rows={un.data.statement.map((x) => [<input key="r" type="radio" name="st" aria-label={`Pick statement line ${x.description}`} checked={pickS === x.id} onChange={() => setPickS(x.id)} />, x.date, x.description, x.moneyOut ? money(x.moneyOut) : '', x.moneyIn ? money(x.moneyIn) : ''])} /></section>
        <section className="space-y-2"><h2 className="font-semibold">In our books, not matched ({un.data.book.length})</h2>
          <Grid head={['', 'Date', 'Voucher', 'Out', 'In']} empty="Nothing unmatched" rows={un.data.book.map((x) => [<input key="r" type="radio" name="bk" aria-label={`Pick book entry ${x.voucher}`} checked={pickB === x.id} onChange={() => setPickB(x.id)} />, x.date, `${x.voucher} ${x.narration}`.slice(0, 50), x.moneyOut ? money(x.moneyOut) : '', x.moneyIn ? money(x.moneyIn) : ''])} /></section>
      </div>}
      {acc && write && <div className="flex flex-wrap items-end gap-3">
        <button className="btn" disabled={!s || !b} onClick={() => run(() => api('/bank/match', 'POST', { statementLineId: pickS, journalLineId: pickB }).then(() => { setPickS(''); setPickB(''); }), 'Matched')}>Match the two selected lines</button>
        {s && <><Select label="Or record the selected statement line (charges, interest) in" value={other} onChange={setOther} options={others} />
          <button className="btn-quiet" disabled={!other} onClick={() => { setBookFor(s.id); run(() => api(`/bank/statement-lines/${s.id}/book`, 'POST', { otherAccountId: other }).then(() => setPickS('')), 'Recorded in the books and matched'); }}>Record and match</button></>}
        <span hidden>{bookFor}</span>
      </div>}
    </div>
  );
}
const Row = ({ l, v, bold }: { l: string; v: number; bold?: boolean }) => <p className={`flex justify-between gap-4 ${bold ? 'border-t border-stone-300 pt-1 font-semibold' : ''}`}><span>{l}</span><span className="tabular-nums">{money(v)}</span></p>;

type G1 = { month: string; note: string; b2b: Record<string, unknown>[]; b2cl: Record<string, unknown>[]; b2cs: Record<string, unknown>[]; cdnr: Record<string, unknown>[]; cdnur: Record<string, unknown>[]; exempt: Record<string, number>; hsn: Record<string, unknown>[]; counts: { invoices: number; creditNotes: number; cancelledInvoices: number } };
type G3 = { note: string; outwardTaxable: { taxable: number; cgst: number; sgst: number; igst: number }; nilRatedExempt: number; inputCredit: { cgst: number; sgst: number; igst: number }; taxPayableAfterCredit: { cgst: number; sgst: number; igst: number }; creditCarriedForward: { cgst: number; sgst: number; igst: number } };

function Table1({ title, rows, cols }: { title: string; rows: Record<string, unknown>[]; cols: [string, string][] }) {
  const cell = (v: unknown) => (typeof v === 'number' ? v.toLocaleString('en-IN') : String(v ?? ''));
  return <section className="space-y-2"><div className="flex items-center justify-between"><h3 className="font-semibold">{title} ({rows.length})</h3>
    <ExportBar name={title.replace(/\W+/g, '-').toLowerCase()} header={cols.map((c) => c[0])} rows={rows.map((r) => cols.map(([, k]) => (typeof r[k] === 'number' ? (r[k] as number) : String(r[k] ?? ''))))} disabled={!rows.length} /></div>
    <Grid head={cols.map((c) => c[0])} empty="None this month" rows={rows.map((r) => cols.map(([, k]) => cell(r[k])))} /></section>;
}

export function GstReturns() {
  const [month, setMonth] = useState(today().slice(0, 7));
  const g1 = useLoad<G1 | null>(`/gst/gstr1?month=${month}`, null); const g3 = useLoad<G3 | null>(`/gst/gstr3b?month=${month}`, null);
  const d = g1.data; const t = g3.data; const tax = ['cgst', 'sgst', 'igst'] as const;
  return (
    <div className="space-y-5">
      <TextField label="Month" type="month" value={month} onChange={setMonth} />
      <p className="rounded-lg border border-maize-200 bg-maize-50 px-3 py-2 text-sm">Working summaries laid out like GSTR-1 and GSTR-3B, for your CA to check and file. They are not portal upload files and nothing is filed from here. Confirm the GST treatment of feed with your CA.</p>
      <Notice error={g1.error || g3.error} />
      {t && <section className="space-y-2"><h2 className="font-semibold">GSTR-3B summary</h2>
        <Grid head={['', 'Taxable value', 'CGST', 'SGST', 'IGST']} rows={[
          ['Outward taxable supplies (net of credit notes)', money(t.outwardTaxable.taxable), money(t.outwardTaxable.cgst), money(t.outwardTaxable.sgst), money(t.outwardTaxable.igst)],
          ['Nil-rated and exempt supplies', money(t.nilRatedExempt), '', '', ''],
          ['Input tax credit for the month', '', ...tax.map((k) => money(t.inputCredit[k]))],
          ['Tax to pay after credit', '', ...tax.map((k) => money(t.taxPayableAfterCredit[k]))],
          ['Credit carried forward', '', ...tax.map((k) => money(t.creditCarriedForward[k]))]]} />
        <p className="text-xs text-stone-600">{t.note}</p></section>}
      {d && <>
        <h2 className="font-semibold">GSTR-1 summary: {d.counts.invoices} invoices, {d.counts.creditNotes} credit notes, {d.counts.cancelledInvoices} cancelled</h2>
        <Table1 title="B2B invoices" rows={d.b2b} cols={[['Invoice', 'invoice'], ['Date', 'date'], ['GSTIN', 'gstin'], ['Customer', 'customer'], ['Place of supply', 'placeOfSupply'], ['Invoice value', 'invoiceValue'], ['Taxable', 'taxable'], ['CGST', 'cgst'], ['SGST', 'sgst'], ['IGST', 'igst']]} />
        <Table1 title="B2C large (inter-state above 2.5 lakh)" rows={d.b2cl} cols={[['Invoice', 'invoice'], ['Date', 'date'], ['Place of supply', 'placeOfSupply'], ['Invoice value', 'invoiceValue'], ['Taxable', 'taxable'], ['IGST', 'igst']]} />
        <Table1 title="B2C small" rows={d.b2cs} cols={[['Place of supply', 'placeOfSupply'], ['Type', 'type'], ['Rate %', 'rate'], ['Taxable', 'taxable'], ['CGST', 'cgst'], ['SGST', 'sgst'], ['IGST', 'igst']]} />
        <Table1 title="Credit notes to registered customers" rows={d.cdnr} cols={[['Note', 'note'], ['Date', 'date'], ['Against', 'against'], ['GSTIN', 'gstin'], ['Customer', 'customer'], ['Note value', 'noteValue'], ['Taxable', 'taxable'], ['CGST', 'cgst'], ['SGST', 'sgst'], ['IGST', 'igst']]} />
        <Table1 title="Credit notes to unregistered customers" rows={d.cdnur} cols={[['Note', 'note'], ['Date', 'date'], ['Against', 'against'], ['Customer', 'customer'], ['Note value', 'noteValue'], ['Taxable', 'taxable'], ['CGST', 'cgst'], ['SGST', 'sgst'], ['IGST', 'igst']]} />
        <Table1 title="Exempt and nil-rated" rows={[{ kind: 'Inter-state, registered', v: d.exempt.interRegistered }, { kind: 'Inter-state, unregistered', v: d.exempt.interUnregistered }, { kind: 'Intra-state, registered', v: d.exempt.intraRegistered }, { kind: 'Intra-state, unregistered', v: d.exempt.intraUnregistered }]} cols={[['Supply', 'kind'], ['Value', 'v']]} />
        <Table1 title="HSN summary" rows={d.hsn} cols={[['HSN', 'hsn'], ['Rate %', 'rate'], ['Bags', 'bags'], ['Taxable', 'taxable'], ['CGST', 'cgst'], ['SGST', 'sgst'], ['IGST', 'igst']]} />
      </>}
    </div>
  );
}

type Closing = { date: string; hasCashAccount: boolean; opening: number; cashIn: number; cashOut: number; expected: number; salesTotal: number; invoices: number; closed: { counted: number; difference: number; note: string } | null };
export function OutletClosing() {
  const me = useMe(); const outlets = useOptions('/locations', (r) => (r.type === 'OUTLET' ? r.name : '')).filter((o) => o.label);
  const [loc, setLoc] = useState(''); const [date, setDate] = useState(today());
  const own = me.role === 'Outlet Manager';
  const q = `/outlets/closing?date=${date}${own ? '' : `&locationId=${loc}`}`;
  const { data, error, load, setError } = useLoad<Closing | null>(own || loc ? q : null, null);
  const [counted, setCounted] = useState(''); const [note, setNote] = useState(''); const [ok, setOk] = useState('');
  const diff = data ? Math.round((Number(counted || 0) - data.expected) * 100) / 100 : 0;
  async function close() {
    setError(''); setOk('');
    try { await api('/outlets/closing', 'POST', { date, countedCash: Number(counted), note: note || undefined, ...(own ? {} : { locationId: loc }) }); setOk('Day closed'); setCounted(''); setNote(''); await load(); } catch (e) { setError((e as Error).message); }
  }
  return (
    <div className="space-y-3">
      <div className="grid max-w-2xl gap-3 sm:grid-cols-2">{!own && <Select label="Outlet" value={loc} onChange={setLoc} options={outlets} />}<TextField label="Date" type="date" value={date} onChange={setDate} /></div>
      <Notice error={error} ok={ok} />
      {data && <section className="card space-y-2 text-sm">
        <Row l="Opening cash" v={data.opening} /><Row l="Cash received today" v={data.cashIn} /><Row l="Cash paid today" v={-data.cashOut} /><Row l="Cash that should be in the drawer" v={data.expected} bold />
        <p className="text-stone-600">Sales invoiced today: {data.invoices} invoices, {money(data.salesTotal)}</p>
        {data.closed ? <p className="font-semibold">Closed. Counted {money(data.closed.counted)}, difference {money(data.closed.difference)}.{data.closed.note && ` Note: ${data.closed.note}`}</p>
          : <div className="grid gap-3 pt-2 sm:grid-cols-3"><TextField label="Cash counted (₹)" type="number" required value={counted} onChange={setCounted} />
            <TextField label={diff ? `Why is it ${money(Math.abs(diff))} ${diff > 0 ? 'more' : 'less'}?` : 'Note'} value={note} onChange={setNote} />
            <div className="flex items-end"><button className="btn" disabled={counted === '' || !data.hasCashAccount} onClick={close}>Close the day</button></div></div>}
        {!data.hasCashAccount && <p className="text-red-700">This outlet has no cash account yet, ask the accounts team to create one.</p>}
      </section>}
    </div>
  );
}

type PB = { from: string; to: string; note: string; rows: { name: string; bags: number; sales: number; cost: number | null; profit: number | null; margin: number | null }[] };
export function ProfitBy() {
  const [by, setBy] = useState('customer'); const [from, setFrom] = useState(today().slice(0, 8) + '01'); const [to, setTo] = useState(today());
  const { data, error } = useLoad<PB | null>(`/reports/profit-by?by=${by}&from=${from}&to=${to}`, null);
  const rows = data?.rows ?? [];
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-3"><Select label="Profit by" value={by} onChange={setBy} none="" options={[{ value: 'customer', label: 'Customer' }, { value: 'product', label: 'Product' }, { value: 'executive', label: 'Sales executive' }]} />
        <TextField label="From" type="date" value={from} onChange={setFrom} /><TextField label="To" type="date" value={to} onChange={setTo} />
        <ExportBar name={`profit-by-${by}`} header={['Name', 'Bags', 'Sales', 'Cost', 'Profit', 'Margin %']} rows={rows.map((r) => [r.name, r.bags, r.sales, r.cost, r.profit, r.margin])} disabled={!rows.length} /></div>
      {data && <p className="text-sm text-stone-600">{data.note}</p>}
      <Notice error={error} />
      <Grid head={['Name', 'Bags', 'Sales', 'Cost', 'Profit', 'Margin']} empty="No sales in this period" rows={rows.map((r) => [r.name, r.bags, money(r.sales), r.cost === null ? 'Cost unknown' : money(r.cost), r.profit === null ? '—' : <strong key="p" className={r.profit < 0 ? 'text-red-700' : ''}>{money(r.profit)}</strong>, r.margin === null ? '—' : `${r.margin}%`])} />
    </div>
  );
}

type DS = { date: string; invoices: number; sales: number; collections: number; payments: number; cashAndBank: number; customersOwe: number; overdue: number; ordersAwaitingApproval: number; belowReorderLevel: number };
export function DailySummary() {
  const [date, setDate] = useState(today()); const { data, error } = useLoad<DS | null>(`/reports/daily-summary?date=${date}`, null);
  const items: [string, string | number][] = data ? [['Invoices raised', data.invoices], ['Sales', money(data.sales)], ['Collections', money(data.collections)], ['Payments and expenses', money(data.payments)], ['Cash and bank', money(data.cashAndBank)], ['Customers owe', money(data.customersOwe)], ['Overdue', money(data.overdue)], ['Orders waiting for approval', data.ordersAwaitingApproval], ['Products below reorder level', data.belowReorderLevel]] : [];
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-3"><TextField label="Date" type="date" value={date} onChange={setDate} /><ExportBar name={`daily-summary-${date}`} header={['Item', 'Value']} rows={items.map(([a, b]) => [a, String(b)])} disabled={!data} /></div>
      <Notice error={error} />
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{items.map(([a, b]) => <div key={a} className="card"><p className="text-sm text-stone-600">{a}</p><p className="mt-1 text-xl font-semibold tabular-nums">{b}</p></div>)}</div>
      <p className="text-sm text-stone-600">To get this by email every evening, set the SMTP details on the server and schedule <code>npm run daily-summary</code> (see the README). Nothing is emailed until you set that up.</p>
    </div>
  );
}
