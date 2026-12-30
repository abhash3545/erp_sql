'use client';
import { useState } from 'react';
import { api } from '@/lib/api';
import { today } from '@/lib/format';
import { useMe } from './AuthContext';
import { can } from '@/lib/roles';
import { ExportBar } from './ExportBar';
import { Grid, Notice, Select, TextField, money, useLoad, useOptions } from './opsui';

type Board = { month: string; note: string; rule: { perBag: number; collectionPct: number; minAchievementPct: number }; rows: { id: string; executive: string; targetBags: number; bags: number; bagsPercent: number | null; targetCollections: number; collections: number; collectionsPercent: number | null; incentive: number; eligible: boolean; overdueCustomers: number; overdueAmount: number }[] };
const pct = (v: number | null) => (v === null ? '—' : `${v}%`);

export function BoardAndIncentive() {
  const me = useMe(); const edit = can(me, 'team.edit') && me.role !== 'Sales Executive';
  const [month, setMonth] = useState(today().slice(0, 7));
  const b = useLoad<Board | null>(`/team/board?month=${month}`, null);
  const [perBag, setPerBag] = useState(''); const [cp, setCp] = useState(''); const [min, setMin] = useState(''); const [ok, setOk] = useState(''); const [error, setError] = useState('');
  const r = b.data?.rule;
  async function saveRule() {
    setError(''); setOk('');
    try { await api('/team/incentive-rule', 'PUT', { perBag: Number(perBag || r?.perBag || 0), collectionPct: Number(cp || r?.collectionPct || 0), minAchievementPct: Number(min || r?.minAchievementPct || 0) }); setOk('Incentive rule saved'); setPerBag(''); setCp(''); setMin(''); await b.load(); } catch (e) { setError((e as Error).message); }
  }
  const rows = b.data?.rows ?? [];
  return (
    <div className="space-y-4">
      <div className="max-w-xs"><TextField label="Month" type="month" value={month} onChange={setMonth} /></div>
      <Notice error={error || b.error} ok={ok} />
      <ExportBar name={`executive-board-${month}`} header={['Executive', 'Target bags', 'Bags', 'Bags %', 'Target collections', 'Collections', 'Collections %', 'Incentive', 'Overdue customers', 'Overdue amount']}
        rows={rows.map((x) => [x.executive, x.targetBags, x.bags, pct(x.bagsPercent), x.targetCollections, x.collections, pct(x.collectionsPercent), x.incentive, x.overdueCustomers, x.overdueAmount])} />
      <Grid head={['Executive', 'Target bags', 'Bags sold', 'Bags %', 'Collection target', 'Collected', 'Collected %', 'Incentive', 'Overdue customers', 'Overdue amount']} empty="No sales executives"
        rows={rows.map((x) => [x.executive, x.targetBags, x.bags, pct(x.bagsPercent), money(x.targetCollections), money(x.collections), pct(x.collectionsPercent), x.eligible ? money(x.incentive) : 'Below minimum', x.overdueCustomers, money(x.overdueAmount)])} />
      {b.data && <p className="text-sm text-stone-600">{b.data.note}</p>}
      {r && <section className="card space-y-3"><h2 className="font-semibold">Incentive rule</h2>
        <p className="text-sm text-stone-600">Now: ₹{r.perBag} per bag, plus {r.collectionPct}% of money collected, paid only when bags sold reach {r.minAchievementPct}% of target.</p>
        {edit && <div className="grid gap-3 sm:grid-cols-4"><TextField label="₹ per bag" type="number" value={perBag} onChange={setPerBag} placeholder={String(r.perBag)} /><TextField label="% of collections" type="number" value={cp} onChange={setCp} placeholder={String(r.collectionPct)} />
          <TextField label="Minimum bag achievement %" type="number" value={min} onChange={setMin} placeholder={String(r.minAchievementPct)} /><button type="button" className="btn self-end" onClick={saveRule}>Save rule</button></div>}</section>}
    </div>
  );
}

type CF = { asOf: string; opening: number; lowestBalance: number; shortfall: boolean; overdueReceivables: number; overdueCountedPercent: number; overduePayables: number; receivablesDueLater: number; note: string; rows: { week: string; collections: number; chequesIn: number; payments: number; chequesOut: number; closing: number }[] };
export function CashFlow() {
  const [days, setDays] = useState('30'); const [od, setOd] = useState('50');
  const f = useLoad<CF | null>(`/reports/cash-flow?days=${Number(days) || 30}&overduePct=${Number(od) || 0}`, null);
  const d = f.data;
  return (
    <div className="space-y-4">
      <div className="grid max-w-xl gap-3 sm:grid-cols-2"><TextField label="Days ahead (7 to 90)" type="number" value={days} onChange={setDays} /><TextField label="% of overdue dues you expect this week" type="number" value={od} onChange={setOd} /></div>
      <Notice error={f.error} />
      {d && <>
        <section className="card grid gap-x-8 gap-y-1 text-sm sm:grid-cols-2">
          <p className="flex justify-between"><span>Cash and bank today</span><b>{money(d.opening)}</b></p><p className="flex justify-between"><span>Lowest balance in the period</span><b className={d.shortfall ? 'text-red-700' : ''}>{money(d.lowestBalance)}</b></p>
          <p className="flex justify-between"><span>Customer dues already overdue</span><span>{money(d.overdueReceivables)}</span></p><p className="flex justify-between"><span>Supplier bills already overdue</span><span>{money(d.overduePayables)}</span></p>
          <p className="flex justify-between"><span>Customer dues falling due after this period</span><span>{money(d.receivablesDueLater)}</span></p>
          {d.shortfall && <p className="col-span-full font-semibold text-red-700">The balance goes below zero. Collect dues or delay payments before then.</p>}
        </section>
        <Grid head={['Week', 'Collections', 'Cheques coming in', 'Supplier payments', 'Cheques going out', 'Closing balance']} rows={d.rows.map((r) => [r.week, money(r.collections), money(r.chequesIn), money(r.payments), money(r.chequesOut), money(r.closing)])} />
        <p className="text-sm text-stone-600">{d.note}</p></>}
    </div>
  );
}

type Snap = { customer: string; mobile: string; executive: string; creditLimit: number; creditDays: number; balance: number; overdue: number; advance: number; available: number;
  lastOrder: { number: number; date: string; bags: number; status: string } | null; lastInvoice: { number: string; date: string; bags: number; total: number } | null; lastReceipt: { date: string; amount: number } | null; lastVisit: { date: string; purpose: string; outcome: string } | null; openTasks: number };
export function CustomerSnapshot() {
  const customers = useOptions('/customers', (r) => r.businessName ?? r.name);
  const [id, setId] = useState('');
  const s = useLoad<Snap | null>(id ? `/customers/${id}/snapshot` : null, null);
  const d = id ? s.data : null;
  return (
    <div className="space-y-4">
      <div className="max-w-md"><Select label="Customer" value={id} onChange={setId} options={customers} /></div>
      <Notice error={s.error} />
      {d && <section className="card grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-3">
        <div><p className="label">Balance owed</p><p className="text-2xl font-semibold">{money(d.balance)}</p><p className={d.overdue > 0 ? 'text-red-700' : 'text-stone-600'}>{money(d.overdue)} overdue</p></div>
        <div><p className="label">Credit</p><p>Limit {money(d.creditLimit)} · {d.creditDays} days</p><p>Room left {money(d.available)}</p>{d.advance > 0 && <p>Advance held {money(d.advance)}</p>}</div>
        <div><p className="label">Last order</p><p>{d.lastOrder ? `#${d.lastOrder.number} on ${d.lastOrder.date}, ${d.lastOrder.bags} bags (${d.lastOrder.status})` : 'None'}</p></div>
        <div><p className="label">Last invoice</p><p>{d.lastInvoice ? `${d.lastInvoice.number} on ${d.lastInvoice.date}, ${d.lastInvoice.bags} bags, ${money(d.lastInvoice.total)}` : 'None'}</p></div>
        <div><p className="label">Last payment</p><p>{d.lastReceipt ? `${money(d.lastReceipt.amount)} on ${d.lastReceipt.date}` : 'None'}</p></div>
        <div><p className="label">Last visit</p><p>{d.lastVisit ? `${d.lastVisit.date}: ${d.lastVisit.purpose}${d.lastVisit.outcome ? ` (${d.lastVisit.outcome})` : ''}` : 'None'}</p><p>{d.openTasks} open task{d.openTasks === 1 ? '' : 's'}</p></div>
        <p className="col-span-full text-stone-600">{d.customer} · {d.mobile} · Executive: {d.executive || 'none'}</p>
      </section>}
    </div>
  );
}
