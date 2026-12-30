'use client';
import { useMemo, useState } from 'react';
import { api } from '@/lib/api';
import { Grid, Notice, TextField, money, useLoad } from './opsui';
import { splitCsv } from './FinanceOps';

type Named = { id: string; name: string; code?: string; sku?: string };
const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');
const find = (list: Named[], key: string) => { const k = norm(key); return list.find((x) => norm(x.name) === k || (x.code && norm(x.code) === k) || (x.sku && norm(x.sku) === k)); };
const today = () => new Date().toISOString().slice(0, 10);
const rows = (text: string) => text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map(splitCsv).filter((r) => !/^(kind|type|sku|material|name)$/i.test(r[0] ?? ''));

type Ledger = { kind: 'customer' | 'supplier' | 'account'; party: Named | undefined; label: string; amount: number; side: 'Dr' | 'Cr' };

/** Opening balances as on the day the books start: parties, other ledgers, finished stock and raw materials. */
export function OpeningBalances() {
  const [part, setPart] = useState<'ledger' | 'stock' | 'raw'>('ledger');
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2" role="tablist">
        {([['ledger', 'Customers, suppliers and ledgers'], ['stock', 'Finished feed stock'], ['raw', 'Raw material stock (kg)']] as const).map(([k, t]) =>
          <button key={k} role="tab" aria-selected={part === k} onClick={() => setPart(k)} className={`chip ${part === k ? 'chip-on' : ''}`}>{t}</button>)}
      </div>
      {part === 'ledger' && <LedgerOpening />}
      {part === 'stock' && <StockOpening />}
      {part === 'raw' && <RawOpening />}
    </div>
  );
}

function LedgerOpening() {
  const customers = useLoad<Named[]>('/customers', []).data;
  const suppliers = useLoad<Named[]>('/suppliers', []).data;
  const accounts = useLoad<(Named & { system: boolean; systemKey: string })[]>('/accounting/accounts', []).data;
  const posted = useLoad<{ id: string; voucher: string; date: string; account: string; party: string; debit: number; credit: number; status: string }[]>('/accounting/opening-balances', []);
  const [date, setDate] = useState(today());
  const [text, setText] = useState('');
  const [again, setAgain] = useState(false);
  const [err, setErr] = useState(''); const [ok, setOk] = useState(''); const [busy, setBusy] = useState(false);
  const ledgers = useMemo(() => accounts.filter((a) => a.systemKey !== 'OPENING_EQUITY' && a.systemKey !== 'RECEIVABLE' && a.systemKey !== 'PAYABLE'), [accounts]);

  const parsed = useMemo(() => rows(text).map((r): Ledger & { error?: string } => {
    const kind = /^c/i.test(r[0] ?? '') ? 'customer' : /^s/i.test(r[0] ?? '') ? 'supplier' : 'account';
    const list = kind === 'customer' ? customers : kind === 'supplier' ? suppliers : ledgers;
    const party = find(list, r[1] ?? ''); const amount = Math.abs(Number((r[2] ?? '').replace(/[₹,\s]/g, '')));
    const side = (r[3] ?? '').toLowerCase().startsWith('c') ? 'Cr' : (r[3] ?? '').toLowerCase().startsWith('d') ? 'Dr' : kind === 'supplier' ? 'Cr' : 'Dr';
    const error = !party ? `"${r[1] ?? ''}" not found` : !(amount > 0) ? 'Amount missing' : undefined;
    return { kind, party, label: r[1] ?? '', amount, side, error };
  }), [text, customers, suppliers, ledgers]);
  const good = parsed.filter((p) => !p.error);
  const dr = good.filter((p) => p.side === 'Dr').reduce((s, p) => s + p.amount, 0);
  const cr = good.filter((p) => p.side === 'Cr').reduce((s, p) => s + p.amount, 0);
  const rec = accounts.find((a) => a.systemKey === 'RECEIVABLE');
  const pay = accounts.find((a) => a.systemKey === 'PAYABLE');

  async function post() {
    setErr(''); setOk('');
    if (!good.length) return setErr('Add at least one valid line.');
    if (parsed.some((p) => p.error)) return setErr('Fix or remove the lines marked in red first.');
    const lines = good.map((p) => {
      const accountId = p.kind === 'customer' ? rec?.id : p.kind === 'supplier' ? pay?.id : p.party!.id;
      return { accountId, ...(p.kind === 'customer' ? { customerId: p.party!.id } : {}), ...(p.kind === 'supplier' ? { supplierId: p.party!.id } : {}), [p.side === 'Dr' ? 'debit' : 'credit']: p.amount };
    });
    if (lines.some((l) => !l.accountId)) return setErr('Receivable or payable account not found in the chart of accounts.');
    setBusy(true);
    try { const r = await api<{ number: string }>('/accounting/opening-balances', 'POST', { date, lines, allowRepeat: again }); setOk(`Posted as ${r.number}.`); setText(''); await posted.load(); }
    catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  }

  return (
    <div className="space-y-4">
      <p className="text-sm text-stone-600">Type or paste one line per balance: <b>kind, name, amount, Dr/Cr</b>. Kind is <i>customer</i>, <i>supplier</i> or <i>account</i> (cash, bank, loan, capital…). Customers owe you (Dr) and suppliers are owed (Cr) unless you say otherwise. Whatever does not balance goes to “Opening balance equity” automatically.</p>
      <div className="grid gap-3 sm:grid-cols-3"><TextField label="Balances as on" type="date" value={date} onChange={setDate} required /></div>
      <label className="block"><span className="label">Balances</span>
        <textarea className="input min-h-40 font-mono text-sm" value={text} onChange={(e) => setText(e.target.value)} placeholder={'customer, Sharma Poultry Farm, 45000\nsupplier, Maize Traders, 120000\naccount, Cash in hand, 15000, Dr'} />
      </label>
      {!!parsed.length && <Grid head={['Kind', 'Name', 'Debit', 'Credit', 'Check']} rows={parsed.map((p) => [p.kind, p.party ? ('name' in p.party ? p.party.name : '') : p.label, p.side === 'Dr' ? money(p.amount) : '', p.side === 'Cr' ? money(p.amount) : '', p.error ? <span className="text-red-700">{p.error}</span> : <span className="text-emerald-700">OK</span>])} />}
      {!!good.length && <p className="text-sm">Debit {money(dr)} · Credit {money(cr)} · Goes to opening balance equity: <b>{money(Math.abs(dr - cr))} {dr > cr ? 'Cr' : cr > dr ? 'Dr' : ''}</b></p>}
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={again} onChange={(e) => setAgain(e.target.checked)} /> Post again anyway even if a party already has an opening balance</label>
      <Notice error={err} ok={ok} />
      <button className="btn" disabled={busy || !good.length} onClick={post} data-save>{busy ? 'Posting…' : 'Post opening balances'}</button>
      <h3 className="pt-4 font-semibold">Already posted</h3>
      <Grid head={['Voucher', 'Date', 'Account', 'Party', 'Debit', 'Credit', 'Status']} rows={posted.data.map((r) => [r.voucher, r.date, r.account, r.party, r.debit ? money(r.debit) : '', r.credit ? money(r.credit) : '', r.status])} empty="No opening balances posted yet" />
    </div>
  );
}

function useLines<T>(build: (r: string[]) => { item: T; error?: string; label: string }) {
  const [text, setText] = useState('');
  const parsed = rows(text).map(build);
  return { text, setText, parsed, good: parsed.filter((p) => !p.error).map((p) => p.item) };
}

function StockOpening() {
  const products = useLoad<Named[]>('/products', []).data;
  const locations = useLoad<Named[]>('/locations', []).data;
  const [date, setDate] = useState(today());
  const [err, setErr] = useState(''); const [ok, setOk] = useState(''); const [busy, setBusy] = useState(false);
  const { text, setText, parsed, good } = useLines((r) => {
    const p = find(products, r[0] ?? ''); const l = find(locations, r[1] ?? ''); const bags = Number(r[2]); const cost = r[3] ? Number(r[3]) : undefined;
    const error = !p ? `Product "${r[0] ?? ''}" not found` : !l ? `Location "${r[1] ?? ''}" not found` : !(Number.isInteger(bags) && bags > 0) ? 'Bags must be a whole number' : undefined;
    return { item: { productId: p?.id, locationId: l?.id, bags, unitCost: cost }, label: `${p?.name ?? r[0]} @ ${l?.name ?? r[1]}`, error };
  });
  async function post() {
    setErr(''); setOk(''); setBusy(true); let n = 0;
    try { for (const g of good) { await api('/stock/documents', 'POST', { type: 'OPENING', docDate: date, ...g }); n++; } setOk(`${n} opening stock entries recorded.`); setText(''); }
    catch (e) { setErr(`${n} done, then stopped: ${(e as Error).message}. Remove the lines already done before retrying.`); } finally { setBusy(false); }
  }
  return (
    <div className="space-y-4">
      <p className="text-sm text-stone-600">One line per product and location: <b>SKU or product name, location, bags, cost per bag</b>. Cost per bag puts the stock value into the books (Inventory against Opening balance equity). Leave it out to record bags only.</p>
      <div className="grid gap-3 sm:grid-cols-3"><TextField label="Stock as on" type="date" value={date} onChange={setDate} required /></div>
      <textarea className="input min-h-40 font-mono text-sm" value={text} onChange={(e) => setText(e.target.value)} placeholder={'BR-STARTER, Central warehouse, 120, 1450'} aria-label="Opening stock lines" />
      {!!parsed.length && <Grid head={['Line', 'Bags', 'Cost per bag', 'Check']} rows={parsed.map((p) => [p.label, (p.item as { bags: number }).bags, (p.item as { unitCost?: number }).unitCost ?? '', p.error ? <span className="text-red-700">{p.error}</span> : <span className="text-emerald-700">OK</span>])} />}
      <Notice error={err} ok={ok} />
      <button className="btn" disabled={busy || !good.length || good.length !== parsed.length} onClick={post} data-save>{busy ? 'Recording…' : 'Record opening stock'}</button>
    </div>
  );
}

function RawOpening() {
  const materials = useLoad<Named[]>('/materials', []).data;
  const locations = useLoad<Named[]>('/locations', []).data;
  const [date, setDate] = useState(today());
  const [err, setErr] = useState(''); const [ok, setOk] = useState(''); const [busy, setBusy] = useState(false);
  const { text, setText, parsed, good } = useLines((r) => {
    const m = find(materials, r[0] ?? ''); const l = find(locations, r[1] ?? ''); const kg = Number(r[2]);
    const error = !m ? `Material "${r[0] ?? ''}" not found` : !l ? `Location "${r[1] ?? ''}" not found` : !(kg > 0) ? 'Kg must be more than zero' : undefined;
    return { item: { materialId: m?.id, locationId: l?.id, qtyKg: kg }, label: `${m?.name ?? r[0]} @ ${l?.name ?? r[1]}`, error };
  });
  async function post() {
    setErr(''); setOk(''); setBusy(true); let n = 0;
    try { for (const g of good) { await api('/materials/adjust', 'POST', { ...g, date, reason: 'Opening stock' }); n++; } setOk(`${n} raw material balances recorded.`); setText(''); }
    catch (e) { setErr(`${n} done, then stopped: ${(e as Error).message}. Remove the lines already done before retrying.`); } finally { setBusy(false); }
  }
  return (
    <div className="space-y-4">
      <p className="text-sm text-stone-600">One line per material and location: <b>material code or name, location, kg</b>. This records the quantity only. Put the money value in the “Inventory” account line on the first tab.</p>
      <div className="grid gap-3 sm:grid-cols-3"><TextField label="Stock as on" type="date" value={date} onChange={setDate} required /></div>
      <textarea className="input min-h-40 font-mono text-sm" value={text} onChange={(e) => setText(e.target.value)} placeholder={'MAIZE, Feed mill, 25000'} aria-label="Opening raw material lines" />
      {!!parsed.length && <Grid head={['Line', 'Kg', 'Check']} rows={parsed.map((p) => [p.label, (p.item as { qtyKg: number }).qtyKg, p.error ? <span className="text-red-700">{p.error}</span> : <span className="text-emerald-700">OK</span>])} />}
      <Notice error={err} ok={ok} />
      <button className="btn" disabled={busy || !good.length || good.length !== parsed.length} onClick={post} data-save>{busy ? 'Recording…' : 'Record opening raw material'}</button>
    </div>
  );
}
