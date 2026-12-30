'use client';
import { useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { Suspense, useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { can, inr, today } from '@/lib/format';
import { useMe } from './AuthContext';
import { Grid } from './AccountReports';

type Stmt = { supplier: { name: string; gstin: string | null }; opening: number; closing: number; rows: { date: string; voucher: string; type: string; narration: string; debit: number; credit: number; balance: number }[] };
type Acct = { id: string; code: string; name: string; cashBank: string };

function View() {
  const id = useSearchParams().get('id');
  const me = useMe();
  const [from, setFrom] = useState(`${today().slice(0, 4)}-04-01`); const [to, setTo] = useState(today());
  const [s, setS] = useState<{ key: string; data: Stmt } | null>(null);
  const [error, setError] = useState(''); const [reload, setReload] = useState(0);
  const [accts, setAccts] = useState<Acct[]>([]);
  const [pay, setPay] = useState({ amount: '', mode: 'Bank transfer', account: '', reference: '', date: today() });
  const [msg, setMsg] = useState('');
  useEffect(() => { api<Acct[]>('/accounting/accounts').then((r) => setAccts(r.filter((a) => a.cashBank !== ''))).catch(() => undefined); }, []);
  const choices = accts.filter((a) => (pay.mode === 'Cash' ? a.cashBank === 'Cash' : a.cashBank === 'Bank'));
  const account = choices.some((a) => a.id === pay.account) ? pay.account : (choices[0]?.id ?? '');
  const key = `${id}|${from}|${to}`;
  useEffect(() => { if (id) api<Stmt>(`/suppliers/${id}/statement?from=${from}&to=${to}`).then((data) => setS({ key, data })).catch((e) => setError(e.message)); }, [id, from, to, key, reload]);
  const d = s?.key === key ? s.data : null;
  async function send(e: React.FormEvent) {
    e.preventDefault(); setMsg('');
    try {
      const r = await api<{ number: string }>('/suppliers/payments', 'POST', { supplierId: id, date: pay.date, amount: Number(pay.amount), mode: pay.mode, cashBankId: account, ...(pay.reference ? { reference: pay.reference } : {}) });
      setMsg(`Payment ${r.number} recorded`); setPay({ ...pay, amount: '', reference: '' }); setReload((n) => n + 1);
    } catch (err) { setMsg((err as Error).message); }
  }
  return (
    <div className="space-y-4">
      <Link href="/purchases/?tab=suppliers" className="text-emerald-800 underline print:hidden">← Suppliers</Link>
      <h1 className="text-2xl font-semibold">Supplier statement{d ? `: ${d.supplier.name}` : ''}</h1>
      <div className="flex flex-wrap items-end gap-3 print:hidden">
        <label><span className="label">From</span><input type="date" className="input" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label><span className="label">To</span><input type="date" className="input" value={to} onChange={(e) => setTo(e.target.value)} /></label>
        <button className="btn" onClick={() => window.print()}>Print</button>
      </div>
      {error && <p role="alert" className="text-red-700">{error}</p>}
      {d && <>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {([['Opening balance', d.opening], ['Billed in period', d.rows.reduce((a, r) => a + r.credit, 0)], ['Paid in period', d.rows.reduce((a, r) => a + r.debit, 0)], ['Closing balance (we owe)', d.closing]] as [string, number][]).map(([l, v]) => (
            <div key={l} className="card"><p className="text-xs text-stone-500">{l}</p><p className="mt-1 text-xl font-semibold tabular-nums">{inr(v)}</p></div>))}
        </div>
        {can(me, 'payments.create') && (
          <form onSubmit={send} className="card flex flex-wrap items-end gap-3 print:hidden">
            <h2 className="w-full font-semibold">Pay this supplier</h2>
            <label><span className="label">Date</span><input type="date" required max={today()} className="input" value={pay.date} onChange={(e) => setPay({ ...pay, date: e.target.value })} /></label>
            <label><span className="label">Amount (₹)</span><input type="number" required min="0.01" step="0.01" className="input w-36" value={pay.amount} onChange={(e) => setPay({ ...pay, amount: e.target.value })} /></label>
            <label><span className="label">Mode</span><select className="input" value={pay.mode} onChange={(e) => setPay({ ...pay, mode: e.target.value })}>{['Cash', 'Bank transfer', 'UPI', 'Cheque'].map((m) => <option key={m}>{m}</option>)}</select></label>
            <label><span className="label">Paid from</span><select className="input" value={account} onChange={(e) => setPay({ ...pay, account: e.target.value })}>{choices.map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}</select></label>
            <label><span className="label">Reference (UTR, cheque no.)</span><input className="input" value={pay.reference} onChange={(e) => setPay({ ...pay, reference: e.target.value })} /></label>
            <button className="btn" disabled={!account}>Record payment</button>
            {msg && <p role="status" className="w-full text-sm">{msg}</p>}
          </form>
        )}
        <Grid name="supplier-statement" head={['Date', 'Voucher', 'Type', 'Details', 'Paid / returned', 'Billed', 'Balance we owe']} wrap rows={d.rows.map((r) => [r.date, r.voucher, r.type, r.narration, r.debit, r.credit, r.balance])} />
      </>}
    </div>
  );
}
export function SupplierStatement() { return <Suspense fallback={null}><View /></Suspense>; }
