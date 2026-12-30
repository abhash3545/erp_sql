'use client';
import { useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { Suspense, useCallback, useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { can, inr, today } from '@/lib/format';
import { useMe } from './AuthContext';
import { Grid } from './AccountReports';
import { Pill } from './Pill';

type L = { id: string; employeeId: string; code: string; name: string; daysInMonth: number; daysPaid: number; basic: number; hra: number; otherAllowance: number; extraEarnings: number; gross: number; pfEmployee: number; pfEmployer: number; esiEmployee: number; esiEmployer: number; professionalTax: number; tds: number; advanceRecovery: number; net: number; uan: string; esiNumber: string; pan: string; bankAccount: string; ifsc: string };
type Run = { id: string; month: string; monthLabel: string; status: string; paid: boolean; paidAt: string | null; voucher: string | null; cancelReason: string | null; totals: Record<string, number>; lines: L[] };
type Acct = { id: string; code: string; name: string; cashBank: string };
const views = ['Salary register', 'Provident fund', 'ESI', 'Bank payment sheet'] as const;

function View() {
  const id = useSearchParams().get('id');
  const me = useMe();
  const [r, setR] = useState<Run | null>(null);
  const [error, setError] = useState(''); const [msg, setMsg] = useState('');
  const [view, setView] = useState<(typeof views)[number]>('Salary register');
  const [accts, setAccts] = useState<Acct[]>([]);
  const [pay, setPay] = useState({ mode: 'Bank transfer', account: '', date: today() });
  const [reason, setReason] = useState('');
  const load = useCallback(() => { if (id) api<Run>(`/payroll/runs/${id}`).then(setR).catch((e) => setError(e.message)); }, [id]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { api<Acct[]>('/accounting/accounts').then((a) => setAccts(a.filter((x) => x.cashBank))).catch(() => undefined); }, []);
  const choices = accts.filter((a) => (pay.mode === 'Cash' ? a.cashBank === 'Cash' : a.cashBank === 'Bank'));
  const account = choices.some((a) => a.id === pay.account) ? pay.account : (choices[0]?.id ?? '');

  async function act(path: string, method: string, body: unknown, done: string) {
    setError(''); setMsg('');
    try { await api(path, method, body); setMsg(done); setReason(''); load(); } catch (e) { setError((e as Error).message); }
  }
  async function edit(l: L, patch: Record<string, number>) {
    setError('');
    try { await api(`/payroll/runs/${id}/lines/${l.id}`, 'PATCH', patch); load(); } catch (e) { setError((e as Error).message); load(); }
  }
  if (!r) return <p>{error || 'Loading…'}</p>;
  const draft = r.status === 'DRAFT';
  const approve = can(me, 'payroll.approve'); const mayEdit = can(me, 'payroll.edit');
  const t = r.totals;
  const num = (v: number, cls = 'w-20') => v;
  void num;
  const cellInput = (l: L, key: 'daysPaid' | 'extraEarnings' | 'advanceRecovery', step: string) => (
    <input type="number" min="0" step={step} defaultValue={l[key]} key={`${l.id}${key}${l[key]}`} aria-label={`${key} for ${l.name}`} className="input w-24 py-1"
      onBlur={(e) => { if (Number(e.target.value) !== l[key]) void edit(l, { [key]: Number(e.target.value) }); }} />
  );
  return (
    <div className="space-y-4">
      <Link href="/payroll/?tab=runs" className="text-emerald-800 underline print:hidden">← Payroll runs</Link>
      <div className="flex flex-wrap items-center gap-3"><h1 className="text-2xl font-semibold">Payroll for {r.monthLabel}</h1><Pill value={r.paid ? 'PAID' : r.status} /></div>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        {([['Gross pay', t.gross], ['PF and ESI deducted', t.pfEmployee + t.esiEmployee], ['Tax and PT deducted', t.tds + t.professionalTax], ['Net pay', t.net], ['Cost to company', t.employerCost]] as [string, number][]).map(([a, b]) => (
          <div key={a} className="card"><p className="text-xs text-stone-500">{a}</p><p className="mt-1 text-xl font-semibold tabular-nums">{inr(b)}</p></div>))}
      </div>
      {r.voucher && <p className="text-sm text-stone-600">Posted to the books as {r.voucher}{r.paidAt ? `, paid on ${r.paidAt}` : ', not paid yet'}.</p>}
      {r.cancelReason && <p className="text-sm text-red-700">Cancelled: {r.cancelReason}</p>}
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      {msg && <p role="status" className="text-sm text-emerald-800">{msg}</p>}

      <div className="flex flex-wrap gap-2 print:hidden">{views.map((v) => <button key={v} className={`chip ${v === view ? 'chip-on' : ''}`} onClick={() => setView(v)}>{v}</button>)}</div>

      {view === 'Salary register' && (
        <div className="card overflow-x-auto p-0">
          <table className="w-full text-left text-sm">
            <thead className="bg-stone-100"><tr>{['Employee', 'Days paid', 'Basic', 'HRA', 'Allowance', 'Overtime / bonus', 'Gross', 'PF', 'ESI', 'Prof. tax', 'TDS', 'Advance recovery', 'Net pay', ''].map((h) => <th key={h} className="whitespace-nowrap px-3 py-3 font-medium">{h}</th>)}</tr></thead>
            <tbody>{r.lines.map((l) => (
              <tr key={l.id} className="border-t border-stone-100 tabular-nums">
                <td className="whitespace-nowrap px-3 py-2 font-sans">{l.name}<br /><span className="text-xs text-stone-500">{l.code}</span></td>
                <td className="px-3 py-2">{draft && mayEdit ? cellInput(l, 'daysPaid', '0.5') : `${l.daysPaid} / ${l.daysInMonth}`}</td>
                <td className="px-3 py-2">{inr(l.basic)}</td><td className="px-3 py-2">{inr(l.hra)}</td><td className="px-3 py-2">{inr(l.otherAllowance)}</td>
                <td className="px-3 py-2">{draft && mayEdit ? cellInput(l, 'extraEarnings', '0.01') : inr(l.extraEarnings)}</td>
                <td className="px-3 py-2 font-medium">{inr(l.gross)}</td><td className="px-3 py-2">{inr(l.pfEmployee)}</td><td className="px-3 py-2">{inr(l.esiEmployee)}</td>
                <td className="px-3 py-2">{inr(l.professionalTax)}</td><td className="px-3 py-2">{inr(l.tds)}</td>
                <td className="px-3 py-2">{draft && mayEdit ? cellInput(l, 'advanceRecovery', '0.01') : inr(l.advanceRecovery)}</td>
                <td className="px-3 py-2 font-semibold">{inr(l.net)}</td>
                <td className="px-3 py-2 print:hidden"><a className="text-emerald-800 underline" href={`/api/v1/payroll/runs/${r.id}/payslip/${l.employeeId}`} target="_blank" rel="noreferrer">Payslip</a></td>
              </tr>))}</tbody>
            <tfoot><tr className="border-t-2 border-stone-300 font-semibold tabular-nums"><td className="px-3 py-3">Total</td><td /><td colSpan={4} /><td className="px-3 py-3">{inr(t.gross)}</td><td className="px-3 py-3">{inr(t.pfEmployee)}</td><td className="px-3 py-3">{inr(t.esiEmployee)}</td><td className="px-3 py-3">{inr(t.professionalTax)}</td><td className="px-3 py-3">{inr(t.tds)}</td><td className="px-3 py-3">{inr(t.advanceRecovery)}</td><td className="px-3 py-3">{inr(t.net)}</td><td /></tr></tfoot>
          </table>
        </div>
      )}
      {view === 'Provident fund' && <Grid name={`pf-${r.month}`} head={['UAN', 'Employee', 'Days paid', 'Employee share', 'Employer share', 'Total']} rows={r.lines.filter((l) => l.pfEmployee || l.pfEmployer).map((l) => [l.uan, l.name, l.daysPaid, l.pfEmployee, l.pfEmployer, l.pfEmployee + l.pfEmployer])} />}
      {view === 'ESI' && <Grid name={`esi-${r.month}`} head={['ESI number', 'Employee', 'Days paid', 'Gross wages', 'Employee share', 'Employer share']} rows={r.lines.filter((l) => l.esiEmployee || l.esiEmployer).map((l) => [l.esiNumber, l.name, l.daysPaid, l.gross, l.esiEmployee, l.esiEmployer])} />}
      {view === 'Bank payment sheet' && <Grid name={`salary-bank-${r.month}`} head={['Employee', 'Account number', 'IFSC', 'Net pay']} rows={r.lines.map((l) => [l.name, l.bankAccount, l.ifsc, l.net])} />}

      <div className="flex flex-wrap items-end gap-3 print:hidden">
        <button className="btn" onClick={() => window.print()}>Print</button>
        {draft && mayEdit && <button className="btn" onClick={() => { if (confirm('Discard this draft payroll?')) void act(`/payroll/runs/${r.id}`, 'DELETE', undefined, 'Discarded').then(() => { location.href = '/payroll/?tab=runs'; }); }}>Discard draft</button>}
        {draft && approve && <button className="btn" onClick={() => { if (confirm('Post this payroll to the books? Figures cannot be changed after this.')) void act(`/payroll/runs/${r.id}/post`, 'POST', undefined, 'Posted to the books'); }}>Post to books</button>}
      </div>
      {draft && <p className="text-sm text-stone-600">Change days paid, overtime or advance recovery in the register above. Totals and deductions recalculate when you leave a box. Only an Accounts Manager or the Owner can post.</p>}

      {r.status === 'POSTED' && approve && !r.paid && (
        <div className="card flex flex-wrap items-end gap-3 print:hidden">
          <h2 className="w-full font-semibold">Pay net salary: {inr(t.net)}</h2>
          <label><span className="label">Date</span><input type="date" max={today()} className="input" value={pay.date} onChange={(e) => setPay({ ...pay, date: e.target.value })} /></label>
          <label><span className="label">Mode</span><select className="input" value={pay.mode} onChange={(e) => setPay({ ...pay, mode: e.target.value })}>{['Cash', 'Bank transfer', 'UPI', 'Cheque'].map((m) => <option key={m}>{m}</option>)}</select></label>
          <label><span className="label">Paid from</span><select className="input" value={account} onChange={(e) => setPay({ ...pay, account: e.target.value })}>{choices.map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}</select></label>
          <button className="btn" disabled={!account} onClick={() => void act(`/payroll/runs/${r.id}/pay`, 'POST', { date: pay.date, mode: pay.mode, cashBankId: account }, 'Salary payment recorded')}>Record payment</button>
        </div>
      )}
      {r.status === 'POSTED' && approve && (
        <div className="card space-y-2 print:hidden">
          <label className="block"><span className="label">Cancel this payroll (reverses the entries, and the payment if made)</span><input className="input" placeholder="Reason" value={reason} onChange={(e) => setReason(e.target.value)} /></label>
          <button className="btn" disabled={reason.trim().length < 5} onClick={() => { if (confirm('Cancel this payroll?')) void act(`/payroll/runs/${r.id}/cancel`, 'POST', { reason: reason.trim() }, 'Payroll cancelled'); }}>Cancel payroll</button>
        </div>
      )}
      {r.status === 'POSTED' && <p className="text-sm text-stone-600">To pay PF, ESI, professional tax or TDS to the authorities, record a <b>Payment</b> voucher in Accounts and choose the matching payable account (see Statutory dues).</p>}
    </div>
  );
}
export function PayrollRun() { return <Suspense fallback={null}><View /></Suspense>; }
