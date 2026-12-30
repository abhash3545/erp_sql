'use client';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { today } from '@/lib/format';
import { useMe } from './AuthContext';
import { can } from '@/lib/roles';
import { ExportBar } from './ExportBar';
import { Grid, Notice, Select, TextField, useLoad, useOptions } from './opsui';

type Level = { id: string; locationId: string; productId: string; location: string; sku: string; product: string; bags: number; levelBags: number; status: string; toOrder: number };
export function ReorderLevels() {
  const me = useMe(); const edit = can(me, 'inventory.edit');
  const { data, error, load, setError } = useLoad<Level[]>('/stock/reorder', []);
  const places = useOptions('/locations', (r) => r.name); const prods = useOptions('/products', (r) => `${r.sku} ${r.name}`);
  const [f, setF] = useState({ locationId: '', productId: '', levelBags: '' }); const [ok, setOk] = useState('');
  async function save(e: React.FormEvent) {
    e.preventDefault(); setError(''); setOk('');
    try { await api('/stock/reorder', 'PUT', { ...f, levelBags: Number(f.levelBags) }); setOk('Reorder level saved'); setF({ ...f, levelBags: '' }); await load(); } catch (x) { setError((x as Error).message); }
  }
  const low = data.filter((d) => d.status === 'Low').length;
  return (
    <div className="space-y-3">
      <p className="text-sm text-stone-600">When the bags in stock fall to the level you set, the product shows as Low and also counts on the owner’s daily summary. {low ? <strong className="text-red-700">{low} below level now.</strong> : 'Nothing is below its level.'}</p>
      {edit && <form onSubmit={save} className="card grid items-end gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Select label="Location" required value={f.locationId} onChange={(v) => setF({ ...f, locationId: v })} options={places} />
        <Select label="Product" required value={f.productId} onChange={(v) => setF({ ...f, productId: v })} options={prods} />
        <TextField label="Reorder when stock is at or below (bags)" type="number" required value={f.levelBags} onChange={(v) => setF({ ...f, levelBags: v })} />
        <button className="btn">Set level</button>
      </form>}
      <Notice error={error} ok={ok} />
      <div className="flex justify-end"><ExportBar name="reorder-levels" header={['Location', 'SKU', 'Product', 'Bags in stock', 'Reorder level', 'Status', 'Suggested order (bags)']} rows={data.map((r) => [r.location, r.sku, r.product, r.bags, r.levelBags, r.status, r.toOrder])} /></div>
      <Grid head={['Location', 'SKU', 'Product', 'In stock', 'Reorder level', 'Status', 'Suggested order']} rows={data.map((r) => [r.location, r.sku, r.product, r.bags, r.levelBags, <span key="s" className={r.status === 'Low' ? 'font-semibold text-red-700' : 'text-emerald-800'}>{r.status}</span>, r.status === 'Low' ? r.toOrder : '—'])} empty="No levels set yet" />
    </div>
  );
}

type Count = { id: string; number: string; date: string; location: string; products: number; difference: number | null; status: string; note: string };
type Sheet = { id: string; number: string; date: string; locationId: string; status: string; note: string; lines: { productId: string; sku: string; product: string; bookBags: number; countedBags: number }[] };

/** Count sheet: pick a place, type what you counted for each product, post it once to adjust the books. */
export function CountSheets() {
  const me = useMe();
  const { data, error, load, setError } = useLoad<Count[]>('/stock/counts', []);
  const places = useOptions('/locations', (r) => r.name);
  const products = useLoad<{ id: string; sku: string; name: string }[]>('/products', []).data;
  const [loc, setLoc] = useState(''); const [date, setDate] = useState(today()); const [note, setNote] = useState('');
  const [qty, setQty] = useState<Record<string, string>>({}); const [open, setOpen] = useState<Sheet | null>(null); const [ok, setOk] = useState('');
  useEffect(() => { if (me.role === 'Outlet Manager' && me.locationId) setLoc(me.locationId); }, [me]);

  const lines = Object.entries(qty).filter(([, v]) => v !== '').map(([productId, v]) => ({ productId, countedBags: Number(v) }));
  async function create() {
    setError(''); setOk('');
    try { const r = await api<{ number: string }>('/stock/counts', 'POST', { locationId: loc, countDate: date, note: note || undefined, lines }); setOk(`Count sheet ${r.number} saved as a draft`); setQty({}); setNote(''); await load(); } catch (e) { setError((e as Error).message); }
  }
  async function view(id: string) { setError(''); try { setOpen(await api<Sheet>(`/stock/counts/${id}`)); } catch (e) { setError((e as Error).message); } }
  async function post(id: string) {
    if (!window.confirm('Post this count? The books will be adjusted to the counted bags. This cannot be undone.')) return;
    setError(''); try { await api(`/stock/counts/${id}/post`, 'POST', {}); setOk('Count posted and stock adjusted'); setOpen(null); await load(); } catch (e) { setError((e as Error).message); }
  }
  async function discard(id: string) { setError(''); try { await api(`/stock/counts/${id}`, 'DELETE'); setOpen(null); await load(); } catch (e) { setError((e as Error).message); } }

  return (
    <div className="space-y-4">
      <Notice error={error} ok={ok} />
      {can(me, 'inventory.create') && <section className="card space-y-3">
        <h2 className="font-semibold">New count sheet</h2>
        <div className="grid gap-3 sm:grid-cols-3">
          <Select label="Location" required value={loc} onChange={setLoc} options={places} />
          <TextField label="Count date" type="date" value={date} onChange={setDate} />
          <TextField label="Note" value={note} onChange={setNote} />
        </div>
        <p className="text-sm text-stone-600">Type the bags you counted. Leave a product empty if you did not count it.</p>
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {products.map((p) => <label key={p.id} className="flex items-center justify-between gap-3 rounded-lg border border-stone-200 px-3 py-2 text-sm"><span>{p.sku} {p.name}</span>
            <input aria-label={`Counted bags for ${p.sku}`} className="input w-24" type="number" min={0} value={qty[p.id] ?? ''} onChange={(e) => setQty({ ...qty, [p.id]: e.target.value })} /></label>)}
        </div>
        <button className="btn" disabled={!loc || !lines.length} onClick={create}>Save count sheet</button>
      </section>}
      {open && <section className="card space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="font-semibold">{open.number} · {open.date} · {open.status === 'POSTED' ? 'Posted' : 'Draft'}</h2>
          <ExportBar name={open.number} header={['SKU', 'Product', 'Book bags', 'Counted', 'Difference']} rows={open.lines.map((l) => [l.sku, l.product, l.bookBags, l.countedBags, l.countedBags - l.bookBags])} /></div>
        <Grid head={['SKU', 'Product', 'Book bags', 'Counted', 'Difference']} rows={open.lines.map((l) => [l.sku, l.product, l.bookBags, l.countedBags, <strong key="d" className={l.countedBags === l.bookBags ? '' : 'text-red-700'}>{l.countedBags - l.bookBags}</strong>])} />
        <div className="flex gap-2">
          {open.status === 'DRAFT' && can(me, 'inventory.approve') && <button className="btn" onClick={() => post(open.id)}>Post and adjust stock</button>}
          {open.status === 'DRAFT' && can(me, 'inventory.edit') && <button className="btn-quiet" onClick={() => discard(open.id)}>Discard draft</button>}
          <button className="btn-quiet" onClick={() => setOpen(null)}>Close</button>
        </div>
      </section>}
      <Grid head={['Sheet', 'Date', 'Location', 'Products', 'Net difference', 'Status', '']} empty="No counts yet"
        rows={data.map((c) => [c.number, c.date, c.location, c.products, c.difference === null ? '—' : c.difference, c.status === 'POSTED' ? 'Posted' : 'Draft', <button key="v" className="font-semibold text-emerald-800 hover:underline" onClick={() => view(c.id)}>Open</button>])} />
    </div>
  );
}
