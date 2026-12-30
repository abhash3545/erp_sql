'use client';
import { useState } from 'react';
import { api } from '@/lib/api';
import { today } from '@/lib/format';
import { useMe } from './AuthContext';
import { can } from '@/lib/roles';
import { ExportBar } from './ExportBar';
import { Grid, Notice, Select, TextField, useLoad, useOptions } from './opsui';

type PO = { id: string; number: string; date: string; expected: string; supplier: string; items: string; orderedKg: number; receivedKg: number; pendingKg: number; value: number; status: string };
type GRN = { id: string; number: string; date: string; po: string; supplier: string; location: string; vehicle: string; items: string; netKg: number; billed: string };
const blank = { materialId: '', qty: '', rate: '', ded: '', moist: '' };

function useMaster() {
  return {
    suppliers: useOptions('/suppliers', (r) => r.name),
    materials: useOptions('/materials', (r) => `${r.code} ${r.name}`),
    locations: useOptions('/locations', (r) => r.name),
  };
}

export function PurchaseOrders() {
  const me = useMe(); const write = can(me, 'purchases.create');
  const m = useMaster(); const list = useLoad<PO[]>('/purchase-orders', []);
  const [supplierId, setSupplierId] = useState(''); const [date, setDate] = useState(today()); const [expected, setExpected] = useState(''); const [note, setNote] = useState('');
  const [lines, setLines] = useState([{ ...blank }]); const [ok, setOk] = useState(''); const [error, setError] = useState('');
  const up = (i: number, k: keyof typeof blank, v: string) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, [k]: v } : l)));
  async function save() {
    setError(''); setOk('');
    try {
      const r = await api<{ number: string }>('/purchase-orders', 'POST', { supplierId, orderDate: date, expectedDate: expected || undefined, note: note || undefined, lines: lines.map((l) => ({ materialId: l.materialId, qtyKg: Number(l.qty), ratePerKg: Number(l.rate) })) });
      setOk(`Purchase order ${r.number} created`); setLines([{ ...blank }]); setNote(''); await list.load();
    } catch (e) { setError((e as Error).message); }
  }
  const close = async (id: string, cancel: boolean) => { setError(''); setOk(''); try { await api(`/purchase-orders/${id}/close`, 'POST', { cancel }); setOk(cancel ? 'Order cancelled' : 'Order closed'); await list.load(); } catch (e) { setError((e as Error).message); } };
  return (
    <div className="space-y-4">
      <Notice error={error || list.error} ok={ok} />
      {write && <section className="card space-y-3"><h2 className="font-semibold">New purchase order</h2>
        <div className="grid gap-3 sm:grid-cols-4"><Select label="Supplier" value={supplierId} onChange={setSupplierId} options={m.suppliers} required />
          <TextField label="Order date" type="date" value={date} onChange={setDate} /><TextField label="Expected on" type="date" value={expected} onChange={setExpected} /><TextField label="Note" value={note} onChange={setNote} /></div>
        {lines.map((l, i) => <div key={i} className="grid gap-3 sm:grid-cols-4"><Select label={`Material ${i + 1}`} value={l.materialId} onChange={(v) => up(i, 'materialId', v)} options={m.materials} />
          <TextField label="Quantity (kg)" type="number" value={l.qty} onChange={(v) => up(i, 'qty', v)} /><TextField label="Rate per kg (₹)" type="number" value={l.rate} onChange={(v) => up(i, 'rate', v)} />
          {lines.length > 1 && <button type="button" className="btn-quiet self-end" onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))}>Remove</button>}</div>)}
        <div className="flex gap-2"><button type="button" className="btn-quiet" onClick={() => setLines((ls) => [...ls, { ...blank }])}>Add another material</button>
          <button type="button" className="btn" disabled={!supplierId || lines.some((l) => !l.materialId || !l.qty || !l.rate)} onClick={save}>Create order</button></div></section>}
      <ExportBar name="purchase-orders" header={['Order', 'Date', 'Supplier', 'Items', 'Ordered kg', 'Received kg', 'Pending kg', 'Value', 'Status']} rows={list.data.map((p) => [p.number, p.date, p.supplier, p.items, p.orderedKg, p.receivedKg, p.pendingKg, p.value, p.status])} />
      <Grid head={['Order', 'Date', 'Supplier', 'Items', 'Ordered kg', 'Received kg', 'Pending kg', 'Value (₹)', 'Status', '']} empty="No purchase orders yet"
        rows={list.data.map((p) => [p.number, p.date, p.supplier, p.items, p.orderedKg, p.receivedKg, p.pendingKg, p.value, p.status,
          write && ['OPEN', 'PARTIAL'].includes(p.status) ? <button key="c" className="btn-quiet" onClick={() => close(p.id, p.receivedKg === 0)}>{p.receivedKg === 0 ? 'Cancel' : 'Close short'}</button> : ''])} />
    </div>
  );
}

export function GoodsReceipts() {
  const me = useMe(); const write = can(me, 'purchases.create');
  const m = useMaster(); const list = useLoad<GRN[]>('/goods-receipts', []); const pos = useLoad<PO[]>('/purchase-orders', []);
  const [poId, setPoId] = useState(''); const [supplierId, setSupplierId] = useState(''); const [locationId, setLocationId] = useState(''); const [date, setDate] = useState(today()); const [vehicle, setVehicle] = useState('');
  const [lines, setLines] = useState([{ ...blank }]); const [ok, setOk] = useState(''); const [error, setError] = useState('');
  const up = (i: number, k: keyof typeof blank, v: string) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, [k]: v } : l)));
  const open = pos.data.filter((p) => ['OPEN', 'PARTIAL'].includes(p.status)).map((p) => ({ value: p.id, label: `${p.number} · ${p.supplier} · ${p.pendingKg} kg pending` }));
  async function save() {
    setError(''); setOk('');
    try {
      const r = await api<{ number: string }>('/goods-receipts', 'POST', { purchaseOrderId: poId || undefined, supplierId: poId ? undefined : supplierId, locationId, receiptDate: date, vehicleNo: vehicle || undefined,
        lines: lines.map((l) => ({ materialId: l.materialId, receivedKg: Number(l.qty), deductionKg: Number(l.ded || 0), ratePerKg: l.rate ? Number(l.rate) : undefined, moisturePct: l.moist ? Number(l.moist) : undefined })) });
      setOk(`${r.number} saved. Stock updated.`); setLines([{ ...blank }]); await Promise.all([list.load(), pos.load()]);
    } catch (e) { setError((e as Error).message); }
  }
  return (
    <div className="space-y-4">
      <Notice error={error || list.error} ok={ok} />
      {write && <section className="card space-y-3"><h2 className="font-semibold">Record goods received</h2>
        <p className="text-sm text-stone-600">Weigh the load at the gate. Enter the weight on the slip and any deduction for moisture, dust or quality; stock goes up by the net weight. Leave the rate empty to use the purchase order rate.</p>
        <div className="grid gap-3 sm:grid-cols-4"><Select label="Against purchase order" value={poId} onChange={setPoId} options={open} none="No order (direct purchase)" />
          {!poId && <Select label="Supplier" value={supplierId} onChange={setSupplierId} options={m.suppliers} required />}
          <Select label="Received at" value={locationId} onChange={setLocationId} options={m.locations} required /><TextField label="Date" type="date" value={date} onChange={setDate} /><TextField label="Vehicle number" value={vehicle} onChange={setVehicle} /></div>
        {lines.map((l, i) => <div key={i} className="grid gap-3 sm:grid-cols-6"><Select label={`Material ${i + 1}`} value={l.materialId} onChange={(v) => up(i, 'materialId', v)} options={m.materials} />
          <TextField label="Weight received (kg)" type="number" value={l.qty} onChange={(v) => up(i, 'qty', v)} /><TextField label="Deduction (kg)" type="number" value={l.ded} onChange={(v) => up(i, 'ded', v)} />
          <TextField label="Moisture %" type="number" value={l.moist} onChange={(v) => up(i, 'moist', v)} /><TextField label="Rate per kg (₹)" type="number" value={l.rate} onChange={(v) => up(i, 'rate', v)} />
          {lines.length > 1 && <button type="button" className="btn-quiet self-end" onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))}>Remove</button>}</div>)}
        <div className="flex gap-2"><button type="button" className="btn-quiet" onClick={() => setLines((ls) => [...ls, { ...blank }])}>Add another material</button>
          <button type="button" className="btn" disabled={!locationId || (!poId && !supplierId) || lines.some((l) => !l.materialId || !l.qty)} onClick={save}>Save receipt</button></div></section>}
      <Grid head={['GRN', 'Date', 'Order', 'Supplier', 'Received at', 'Vehicle', 'Items', 'Net kg', 'Billing']} empty="Nothing received yet" rows={list.data.map((g) => [g.number, g.date, g.po, g.supplier, g.location, g.vehicle, g.items, g.netKg, g.billed])} />
    </div>
  );
}

export function IssueMaterial() {
  const me = useMe(); const write = can(me, 'purchases.create');
  const m = useMaster(); const stock = useLoad<{ id: string; material: string; location: string; stockKg: number }[]>('/materials/stock', []);
  const [materialId, setMaterialId] = useState(''); const [locationId, setLocationId] = useState(''); const [qty, setQty] = useState(''); const [date, setDate] = useState(today()); const [note, setNote] = useState('');
  const [ok, setOk] = useState(''); const [error, setError] = useState('');
  async function save() {
    setError(''); setOk('');
    try { const r = await api<{ balanceKg: number }>('/materials/issue', 'POST', { materialId, locationId, qtyKg: Number(qty), date, note: note || undefined }); setOk(`Issued. ${r.balanceKg} kg left.`); setQty(''); await stock.load(); } catch (e) { setError((e as Error).message); }
  }
  return (
    <div className="space-y-4">
      <Notice error={error || stock.error} ok={ok} />
      {write ? <section className="card space-y-3"><h2 className="font-semibold">Issue raw material to production</h2>
        <div className="grid gap-3 sm:grid-cols-5"><Select label="Material" value={materialId} onChange={setMaterialId} options={m.materials} required /><Select label="From" value={locationId} onChange={setLocationId} options={m.locations} required />
          <TextField label="Quantity (kg)" type="number" value={qty} onChange={setQty} /><TextField label="Date" type="date" value={date} onChange={setDate} /><TextField label="Batch or note" value={note} onChange={setNote} /></div>
        <button type="button" className="btn" disabled={!materialId || !locationId || !qty} onClick={save}>Issue</button></section> : <p className="text-sm text-stone-600">You can view stock here but not issue it.</p>}
      <Grid head={['Material', 'Location', 'In stock (kg)']} empty="No stock yet" rows={stock.data.map((s) => [s.material, s.location, s.stockKg])} />
    </div>
  );
}
