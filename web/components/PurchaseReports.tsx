'use client';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { inr, today } from '@/lib/format';
import { useMe } from './AuthContext';
import { Grid } from './AccountReports';

type Row = Record<string, string | number>;
const first = () => `${today().slice(0, 8)}01`;

export function PurchaseReports() {
  const me = useMe();
  const mayGst = me.isOwner || me.permissions.includes('accounts.view');
  const names = [...(mayGst ? ['GST payable summary'] : []), 'Purchase register', 'Input credit register'] as const;
  const [which, setWhich] = useState<string>(names[0]);
  const [from, setFrom] = useState(first()); const [to, setTo] = useState(today());
  const [data, setData] = useState<{ key: string; d: Record<string, unknown> } | null>(null);
  const [error, setError] = useState('');
  const key = `${which}|${from}|${to}`;
  useEffect(() => {
    setError('');
    const p = { 'GST payable summary': 'gst-summary', 'Purchase register': 'register', 'Input credit register': 'itc' }[which];
    api<Record<string, unknown>>(`/purchases/reports/${p}?from=${from}&to=${to}`).then((d) => setData({ key, d })).catch((e) => setError(e.message));
  }, [which, from, to, key]);
  const d = data?.key === key ? data.d : null;
  type Heads = { cgst: number; sgst: number; igst: number };
  const g = d as unknown as { note: string; outward: Heads & { taxable: number }; inputCredit: Heads; payInCash: Heads; creditCarriedForward: Heads; ledgerCheck: Heads & { agrees: boolean } } | null;
  const t = d as unknown as { note?: string; rows: Row[]; totals: Row } | null;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">{names.map((n) => <button key={n} className={`chip ${n === which ? 'chip-on' : ''}`} onClick={() => setWhich(n)}>{n}</button>)}</div>
      <div className="flex flex-wrap gap-3">
        <label><span className="label">From</span><input type="date" className="input" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label><span className="label">To</span><input type="date" className="input" value={to} onChange={(e) => setTo(e.target.value)} /></label>
      </div>
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      {g && which === 'GST payable summary' && <>
        <Grid name="gst-payable-summary" head={['', 'CGST', 'SGST', 'IGST']} rows={[
          ['Tax on sales (after credit notes)', g.outward.cgst, g.outward.sgst, g.outward.igst],
          ['Input credit from purchases', g.inputCredit.cgst, g.inputCredit.sgst, g.inputCredit.igst],
          ['To pay in cash after set-off', g.payInCash.cgst, g.payInCash.sgst, g.payInCash.igst],
          ['Credit left to carry forward', g.creditCarriedForward.cgst, g.creditCarriedForward.sgst, g.creditCarriedForward.igst],
        ]} />
        <p className="text-sm">Taxable sales in the period: <b>{inr(g.outward.taxable)}</b>. Input credit in the ledger agrees with the register: <b>{g.ledgerCheck.agrees ? 'Yes' : 'No, check manual journals on the input tax accounts'}</b>.</p>
        <p className="text-sm text-stone-600">{g.note}</p>
      </>}
      {t && which === 'Purchase register' && <Grid name="purchase-register" head={['Date', 'Type', 'Voucher', 'Supplier', 'GSTIN', 'Invoice no.', 'Taxable', 'CGST', 'SGST', 'IGST', 'Total']}
        rows={[...t.rows.map((r) => [r.date, r.type, r.voucher, r.supplier, r.gstin, r.invoiceNo, r.taxable, r.cgst, r.sgst, r.igst, r.total]), ['Total', '', '', '', '', '', t.totals.taxable, t.totals.cgst, t.totals.sgst, t.totals.igst, t.totals.total]]} />}
      {t && which === 'Input credit register' && <>
        <Grid name="input-credit-register" head={['Date', 'Type', 'Supplier', 'GSTIN', 'Invoice no.', 'CGST credit', 'SGST credit', 'IGST credit', 'Tax not claimed']}
          rows={[...t.rows.map((r) => [r.date, r.type, r.supplier, r.gstin, r.invoiceNo, r.cgst, r.sgst, r.igst, r.blocked]), ['Total', '', '', '', '', t.totals.cgst, t.totals.sgst, t.totals.igst, t.totals.blocked]]} />
        <p className="text-sm text-stone-600">{t.note}</p>
      </>}
    </div>
  );
}
