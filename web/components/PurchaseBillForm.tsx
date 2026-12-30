'use client';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { inr, today } from '@/lib/format';

type Lookups = {
  suppliers: { id: string; name: string; gstin: string | null; stateCode: string; paymentDays: number }[];
  products: { id: string; sku: string; name: string; hsnCode: string; gstRate: number }[];
  locations: { id: string; name: string; stateCode: string }[];
  accounts: { id: string; label: string; isDefault: boolean }[];
};
type Line = { id: number; kind: 'PRODUCT' | 'ACCOUNT'; productId: string; accountId: string; description: string; hsnCode: string; qty: string; unit: string; rate: string; gstRate: string; itc: boolean };
const blank = (id: number, accountId = ''): Line => ({ id, kind: 'PRODUCT', productId: '', accountId, description: '', hsnCode: '', qty: '', unit: 'KG', rate: '', gstRate: '5', itc: true });
const rates = ['0', '5', '12', '18', '28'];
const units = [['KG', 'Kilogram (kg)'], ['QTL', 'Quintal (100 kg)'], ['TON', 'Tonne (1000 kg)'], ['BAG', 'Bag'], ['LTR', 'Litre'], ['NOS', 'Number'], ['SET', 'Set'], ['MTR', 'Metre'], ['SVC', 'Service or job']] as const;

export function PurchaseBillForm() {
  const router = useRouter();
  const [lk, setLk] = useState<Lookups | null>(null);
  const [supplierId, setSupplierId] = useState('');
  const [locationId, setLocationId] = useState('');
  const [invNo, setInvNo] = useState('');
  const [invDate, setInvDate] = useState(today());
  const [billDate, setBillDate] = useState(today());
  const [dueDate, setDueDate] = useState('');
  const [narration, setNarration] = useState('');
  const [lines, setLines] = useState<Line[]>([blank(1)]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [unbilled, setUnbilled] = useState<{ id: string; number: string; date: string; netKg: number; value: number; items: string }[]>([]);
  const [picked, setPicked] = useState<string[]>([]);
  useEffect(() => { setPicked([]); if (!supplierId) { setUnbilled([]); return; } api<typeof unbilled>(`/goods-receipts/unbilled?supplierId=${supplierId}`).then(setUnbilled).catch(() => setUnbilled([])); }, [supplierId]);
  useEffect(() => {
    api<Lookups>('/purchases/lookups').then((r) => { setLk(r); setLocationId(r.locations[0]?.id ?? ''); setLines([blank(1, r.accounts.find((a) => a.isDefault)?.id ?? '')]); }).catch((e) => setError(e.message));
  }, []);
  const supplier = lk?.suppliers.find((s) => s.id === supplierId);
  const loc = lk?.locations.find((l) => l.id === locationId);
  const registered = !!supplier?.gstin;
  const intra = !!supplier && !!loc && supplier.stateCode === loc.stateCode;
  const set = (id: number, patch: Partial<Line>) => setLines((ls) => ls.map((l) => (l.id === id ? { ...l, ...patch } : l)));
  const pickProduct = (id: number, productId: string) => {
    const p = lk?.products.find((x) => x.id === productId);
    set(id, { productId, ...(p ? { hsnCode: p.hsnCode, gstRate: String(p.gstRate) } : {}) });
  };
  // Display estimate only. The server works out the official figures.
  const calc = lines.map((l) => {
    const taxable = Math.round((Number(l.qty) || 0) * (Number(l.rate) || 0) * 100) / 100;
    const rate = registered ? Number(l.gstRate) || 0 : 0;
    return { taxable, tax: Math.round(taxable * rate) / 100, claim: l.itc && registered };
  });
  const taxable = calc.reduce((s, c) => s + c.taxable, 0), tax = calc.reduce((s, c) => s + c.tax, 0), claimable = calc.reduce((s, c) => s + (c.claim ? c.tax : 0), 0);
  const total = Math.round(taxable + tax);

  async function save() {
    setBusy(true); setError('');
    try {
      const r = await api<{ id: string }>('/purchases/bills', 'POST', {
        supplierId, supplierInvoiceNo: invNo, supplierInvoiceDate: invDate, billDate, locationId, ...(dueDate ? { dueDate } : {}), ...(narration.trim() ? { narration: narration.trim() } : {}), ...(picked.length ? { goodsReceiptIds: picked } : {}),
        lines: lines.map((l) => ({
          kind: l.kind, ...(l.kind === 'PRODUCT' ? { productId: l.productId } : { accountId: l.accountId, description: l.description }),
          ...(l.kind === 'PRODUCT' && l.description ? { description: l.description } : {}), ...(l.hsnCode ? { hsnCode: l.hsnCode } : {}),
          qty: Number(l.qty), ...(l.kind === 'ACCOUNT' ? { unit: l.unit } : {}), rate: Number(l.rate), gstRate: registered ? Number(l.gstRate) : 0, itcEligible: l.itc,
        })),
      });
      router.push(`/purchases/view/?id=${r.id}`);
    } catch (e) { setError((e as Error).message); }
    setBusy(false);
  }

  return (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <h1 className="text-2xl font-semibold">Enter purchase bill</h1>
      {unbilled.length > 0 && <div className="card space-y-2 text-sm"><p className="font-semibold">Raw material received from this supplier, not yet billed</p>
        <p className="text-stone-600">Tick the receipts this bill covers. They are then marked as billed, and the bill is linked to them.</p>
        {unbilled.map((g) => <label key={g.id} className="flex items-start gap-2"><input type="checkbox" className="mt-1" checked={picked.includes(g.id)} onChange={(e) => setPicked(e.target.checked ? [...picked, g.id] : picked.filter((x) => x !== g.id))} />
          <span>{g.number} on {g.date}: {g.items} ({g.netKg} kg, worth about {inr(g.value)})</span></label>)}
        {picked.length > 0 && <p className="font-medium">Selected receipts are worth about {inr(unbilled.filter((g) => picked.includes(g.id)).reduce((s, g) => s + g.value, 0))} before tax. This bill: {inr(taxable)} before tax.</p>}</div>}
      <div className="card grid gap-3 md:grid-cols-3">
        <label className="md:col-span-2"><span className="label">Supplier</span>
          <select required className="input" value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
            <option value="">Choose supplier</option>{lk?.suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}{s.gstin ? ` (${s.gstin})` : ' (no GSTIN)'}</option>)}
          </select></label>
        <label><span className="label">Goods received at</span>
          <select required className="input" value={locationId} onChange={(e) => setLocationId(e.target.value)}>{lk?.locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></label>
        <label><span className="label">Supplier invoice no.</span><input required className="input" maxLength={50} value={invNo} onChange={(e) => setInvNo(e.target.value)} /></label>
        <label><span className="label">Supplier invoice date</span><input required type="date" max={today()} className="input" value={invDate} onChange={(e) => setInvDate(e.target.value)} /></label>
        <label><span className="label">Date received in books</span><input required type="date" max={today()} className="input" value={billDate} onChange={(e) => setBillDate(e.target.value)} /></label>
        <label><span className="label">Due date (blank = supplier&apos;s payment days)</span><input type="date" className="input" value={dueDate} onChange={(e) => setDueDate(e.target.value)} /></label>
        <p className="self-end text-sm text-stone-600 md:col-span-2">
          {supplier && loc ? (!registered ? 'This supplier has no GSTIN, so no GST can be charged or claimed on this bill.' : intra ? 'Same state: CGST and SGST apply.' : 'Different state: IGST applies.') : 'Choose the supplier and where the goods arrive.'}
        </p>
      </div>

      <div className="space-y-3">
        {lines.map((l, i) => (
          <div key={l.id} className="card grid gap-3 md:grid-cols-6">
            <label><span className="label">Type</span>
              <select className="input" value={l.kind} onChange={(e) => set(l.id, { kind: e.target.value as Line['kind'] })}>
                <option value="PRODUCT">Feed bags (stock)</option><option value="ACCOUNT">Raw material or other</option></select></label>
            {l.kind === 'PRODUCT'
              ? <label className="md:col-span-2"><span className="label">Product</span><select required className="input" value={l.productId} onChange={(e) => pickProduct(l.id, e.target.value)}><option value="">Choose product</option>{lk?.products.map((p) => <option key={p.id} value={p.id}>{p.sku} {p.name}</option>)}</select></label>
              : <><label><span className="label">Booked to</span><select required className="input" value={l.accountId} onChange={(e) => set(l.id, { accountId: e.target.value })}>{lk?.accounts.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}</select></label>
                <label><span className="label">What was bought</span><input required className="input" maxLength={300} value={l.description} onChange={(e) => set(l.id, { description: e.target.value })} /></label></>}
            <label><span className="label">HSN</span><input className="input" inputMode="numeric" value={l.hsnCode} onChange={(e) => set(l.id, { hsnCode: e.target.value })} /></label>
            <label><span className="label">{l.kind === 'PRODUCT' ? 'Bags' : 'Quantity'}</span><input required type="number" min={l.kind === 'PRODUCT' ? '1' : '0.001'} step={l.kind === 'PRODUCT' ? '1' : '0.001'} className="input" value={l.qty} onChange={(e) => set(l.id, { qty: e.target.value })} /></label>
            {l.kind === 'ACCOUNT' && <label><span className="label">Unit</span><select className="input" value={l.unit} onChange={(e) => set(l.id, { unit: e.target.value })}>{units.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select></label>}
            <label><span className="label">{l.kind === 'ACCOUNT' ? `Rate per ${(units.find(([v]) => v === l.unit)?.[1] ?? 'unit').split(' (')[0]!.toLowerCase()} (₹, before GST)` : 'Rate per bag (₹, before GST)'}</span><input required type="number" min="0" step="0.01" className="input" value={l.rate} onChange={(e) => set(l.id, { rate: e.target.value })} /></label>
            <label><span className="label">GST %</span>
              <select className="input" disabled={!registered} value={registered ? l.gstRate : '0'} onChange={(e) => set(l.id, { gstRate: e.target.value })}>{[...new Set([...rates, l.gstRate])].map((r) => <option key={r}>{r}</option>)}</select></label>
            <label className="flex items-end gap-2 pb-2 text-sm md:col-span-2"><input type="checkbox" checked={l.itc} disabled={!registered} onChange={(e) => set(l.id, { itc: e.target.checked })} />Tax can be claimed as input credit</label>
            <p className="self-end pb-2 text-sm tabular-nums md:col-span-2">Line value {inr(calc[i].taxable)} + GST {inr(calc[i].tax)}</p>
            {lines.length > 1 && <button type="button" className="btn self-end md:col-start-6" onClick={() => setLines(lines.filter((x) => x.id !== l.id))}>Remove line</button>}
          </div>
        ))}
        <button type="button" className="btn" onClick={() => setLines([...lines, blank(Math.max(...lines.map((x) => x.id)) + 1, lk?.accounts.find((a) => a.isDefault)?.id ?? '')])}>Add line</button>
      </div>

      <div className="card space-y-3">
        <label className="block"><span className="label">Narration (optional)</span><textarea className="input min-h-20" maxLength={1000} value={narration} onChange={(e) => setNarration(e.target.value)} /></label>
        <dl className="grid max-w-md grid-cols-2 gap-1 text-sm tabular-nums">
          <dt>Taxable value</dt><dd className="text-right">{inr(taxable)}</dd>
          <dt>GST on bill</dt><dd className="text-right">{inr(tax)}</dd>
          <dt>Claimable as input credit</dt><dd className="text-right">{inr(claimable)}</dd>
          <dt className="font-semibold">Bill total (rounded)</dt><dd className="text-right font-semibold">{inr(total)}</dd>
        </dl>
        <p className="text-xs text-stone-500">These figures are an estimate. The system calculates the final tax and rounding when you save, and the bill cannot be edited afterwards (cancel and enter again).</p>
        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
        <button className="btn" disabled={busy || !supplierId}>{busy ? 'Saving…' : 'Save purchase bill'}</button>
      </div>
    </form>
  );
}
