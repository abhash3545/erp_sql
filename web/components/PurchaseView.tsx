'use client';
import { useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { Suspense, useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { can, inr, today } from '@/lib/format';
import { useMe } from './AuthContext';
import { Pill } from './Pill';

type Bill = {
  id: string; voucher: string; supplier: { id: string; name: string; gstin: string | null }; supplierInvoiceNo: string; supplierInvoiceDate: string; billDate: string; dueDate: string; location: string; placeOfSupply: string; intraState: boolean;
  status: string; narration: string | null; cancelReason: string | null; taxable: number; cgst: number; sgst: number; igst: number; roundOff: number; total: number;
  lines: { id: string; kind: string; description: string; hsn: string; qty: number; unit: string; rate: number; gstRate: number; itcEligible: boolean; taxable: number; returned: number }[];
  returns: { voucher: string; date: string; reason: string; total: number }[];
};

function View() {
  const id = useSearchParams().get('id');
  const me = useMe();
  const [b, setB] = useState<Bill | null>(null);
  const [error, setError] = useState(''); const [msg, setMsg] = useState('');
  const [reason, setReason] = useState('');
  const [back, setBack] = useState<Record<string, string>>({});
  const [reload, setReload] = useState(0);
  useEffect(() => { if (id) api<Bill>(`/purchases/bills/${id}`).then(setB).catch((e) => setError(e.message)); }, [id, reload]);
  async function run(path: string, body: unknown, done: string) {
    setError(''); setMsg('');
    try { await api(path, 'POST', body); setMsg(done); setReason(''); setBack({}); setReload((n) => n + 1); } catch (e) { setError((e as Error).message); }
  }
  if (!b) return <p>{error || 'Loading…'}</p>;
  const mayApprove = can(me, 'purchases.approve');
  const lines = Object.entries(back).filter(([, q]) => Number(q) > 0).map(([billLineId, q]) => ({ billLineId, qty: Number(q) }));
  return (
    <div className="space-y-4">
      <Link href="/purchases/?tab=bills" className="text-emerald-800 underline print:hidden">← Purchase bills</Link>
      <div className="flex flex-wrap items-center gap-3"><h1 className="text-2xl font-semibold">Purchase bill {b.voucher}</h1><Pill value={b.status} /></div>
      <div className="card grid gap-2 text-sm md:grid-cols-3">
        <p><span className="text-stone-500">Supplier</span><br />{b.supplier.name}<br />GSTIN {b.supplier.gstin ?? 'none'}</p>
        <p><span className="text-stone-500">Supplier invoice</span><br />{b.supplierInvoiceNo} dated {b.supplierInvoiceDate}</p>
        <p><span className="text-stone-500">Booked on</span><br />{b.billDate}, due {b.dueDate}</p>
        <p><span className="text-stone-500">Received at</span><br />{b.location}</p>
        <p><span className="text-stone-500">Tax type</span><br />{b.intraState ? 'CGST and SGST' : 'IGST'} (place of supply {b.placeOfSupply})</p>
        {b.narration && <p><span className="text-stone-500">Narration</span><br />{b.narration}</p>}
        {b.cancelReason && <p className="text-red-700">Cancelled: {b.cancelReason}</p>}
      </div>
      <div className="card overflow-x-auto p-0">
        <table className="w-full text-left text-sm">
          <thead className="bg-stone-100"><tr>{['Item', 'HSN', 'Qty', 'Rate', 'GST %', 'Credit', 'Taxable', 'Returned', ...(mayApprove && b.status === 'POSTED' ? ['Return now'] : [])].map((h) => <th key={h} className="whitespace-nowrap px-4 py-3 font-medium">{h}</th>)}</tr></thead>
          <tbody>{b.lines.map((l) => (
            <tr key={l.id} className="border-t border-stone-100">
              <td className="px-4 py-2">{l.description}</td><td className="px-4 py-2">{l.hsn}</td><td className="px-4 py-2">{l.qty} {l.unit}</td><td className="px-4 py-2 tabular-nums">{inr(l.rate)}</td>
              <td className="px-4 py-2">{l.gstRate}</td><td className="px-4 py-2">{l.itcEligible ? 'Claimed' : 'Not claimed'}</td><td className="px-4 py-2 tabular-nums">{inr(l.taxable)}</td><td className="px-4 py-2">{l.returned || ''}</td>
              {mayApprove && b.status === 'POSTED' && <td className="px-4 py-2"><input type="number" min="0" max={l.qty - l.returned} step={l.kind === 'PRODUCT' ? 1 : 0.001} className="input w-24" aria-label={`Return quantity for ${l.description}`} value={back[l.id] ?? ''} onChange={(e) => setBack({ ...back, [l.id]: e.target.value })} /></td>}
            </tr>))}</tbody>
        </table>
      </div>
      <dl className="card grid max-w-md grid-cols-2 gap-1 text-sm tabular-nums">
        <dt>Taxable value</dt><dd className="text-right">{inr(b.taxable)}</dd>
        {b.intraState ? <><dt>CGST</dt><dd className="text-right">{inr(b.cgst)}</dd><dt>SGST</dt><dd className="text-right">{inr(b.sgst)}</dd></> : <><dt>IGST</dt><dd className="text-right">{inr(b.igst)}</dd></>}
        <dt>Round off</dt><dd className="text-right">{inr(b.roundOff)}</dd>
        <dt className="font-semibold">Total payable</dt><dd className="text-right font-semibold">{inr(b.total)}</dd>
      </dl>
      {b.returns.length > 0 && <div className="card text-sm"><h2 className="mb-1 font-semibold">Debit notes</h2>{b.returns.map((r) => <p key={r.voucher}>{r.voucher}, {r.date}: {inr(r.total)}. {r.reason}</p>)}</div>}
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      {msg && <p role="status" className="text-sm text-emerald-800">{msg}</p>}
      {mayApprove && b.status === 'POSTED' && (
        <div className="card space-y-3 print:hidden">
          <label className="block"><span className="label">Reason (needed for a debit note or a cancellation)</span><input className="input" value={reason} onChange={(e) => setReason(e.target.value)} /></label>
          <div className="flex flex-wrap gap-2">
            <button className="btn" disabled={!lines.length || reason.trim().length < 5} onClick={() => run('/purchases/returns', { billId: b.id, returnDate: today(), reason: reason.trim(), lines }, 'Debit note recorded')}>Record debit note for the quantities above</button>
            <button className="btn" disabled={reason.trim().length < 5} onClick={() => { if (confirm('Cancel this bill? Stock and tax entries will be reversed.')) void run(`/purchases/bills/${b.id}/cancel`, { reason: reason.trim() }, 'Bill cancelled'); }}>Cancel whole bill</button>
          </div>
        </div>
      )}
    </div>
  );
}
export function PurchaseView() { return <Suspense fallback={null}><View /></Suspense>; }
