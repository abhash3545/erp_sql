'use client';
import Link from 'next/link';
import { Pill } from './Pill';
import { statusText } from '@/lib/format';
import { useCallback, useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { categories, type FormField, type Option, type Resource, type Row, type RowAction } from '@/lib/resources';
import { useMe } from './AuthContext';
import { ExportBar } from './ExportBar';
import { AskDialog } from './AskDialog';

const words: Record<string, string> = {
  CENTRAL_WAREHOUSE: 'Central warehouse', GODOWN: 'Godown', OUTLET: 'Outlet',
  OPENING: 'Opening', SALES_INVOICE: 'Sales invoice', CREDIT_NOTE: 'Credit note', REVERSAL: 'Reversal', JOURNAL: 'Journal', PAYMENT: 'Payment', CONTRA: 'Contra', RECEIPT: 'Receipt', DAMAGE: 'Damaged', EXPIRY: 'Expired', COUNT: 'Physical count', COUNT_ADJUSTMENT: 'Count adjustment',
  TRANSFER_IN: 'Transfer in', TRANSFER_OUT: 'Transfer out', DISPATCH: 'Dispatch', SALES_RETURN: 'Sales return',
  ...Object.fromEntries(categories.map((c) => [c.value, c.label])),
};
const MONEY = ['creditLimit', 'rate', 'unitCost', 'amount', 'total', 'taxable', 'tax', 'outstanding', 'overdue', 'available', 'current', 'd1_30', 'd31_60', 'd61_90', 'd90p', 'debit', 'credit', 'balance', 'monthSales', 'yearSales', 'sales', 'collections', 'expenses', 'cogs', 'profit', 'invoiced', 'gross', 'net', 'deductions', 'employerCost', 'given', 'recovered', 'owed', 'monthlyRecovery'];
const SUMMABLE = ['outstanding', 'overdue', 'amount', 'total', 'taxable', 'tax', 'current', 'd1_30', 'd31_60', 'd61_90', 'd90p', 'debit', 'credit', 'monthSales', 'yearSales', 'sales', 'collections', 'expenses', 'cogs', 'profit', 'invoiced', 'gross', 'net', 'deductions', 'employerCost', 'given', 'recovered', 'owed'];
const PAGE = 25;
const show = (key: string, v: unknown) =>
  key === 'at' && v ? new Date(String(v)).toLocaleString('en-IN')
  : key === 'isActive' ? (v ? 'Active' : 'Inactive')
  : MONEY.includes(key) && v !== null ? `₹${Number(v).toLocaleString('en-IN')}`
  : v === null || v === undefined || v === '' ? '—' : (words[String(v)] ?? String(v));

/** Status columns show as a coloured pill. */
function cellText(k: string, r: Row) {
  const text = show(k, r[k]);
  if ((k !== 'status' && k !== 'isActive') || text === '—') return text;
  const raw = k === 'isActive' ? (r[k] ? 'Active' : 'Inactive') : String(r[k] ?? '');
  return <Pill value={raw} label={text === raw ? statusText(raw) : text} />;
}

export function LiveResource({ config }: { config: Resource }) {
  const me = useMe();
  const [rows, setRows] = useState<Row[]>([]);
  const [dFrom, setDFrom] = useState(''); const [dTo, setDTo] = useState('');
  const [options, setOptions] = useState<Record<string, Option[]>>({});
  const [editing, setEditing] = useState<Row | 'new' | null>(null);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [duplicate, setDuplicate] = useState<Record<string, unknown> | null>(null);
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [page, setPage] = useState(0);
  const [saved, setSaved] = useState('');
  const [acting, setActing] = useState<{ action: RowAction; row: Row } | null>(null);

  const load = useCallback(() => api<Row[]>(config.path).then(setRows).catch((e) => setError(e.message)).finally(() => setLoaded(true)), [config.path]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    for (const f of config.fields) {
      if (typeof f.options === 'function' && (!f.show || f.show(me))) {
        f.options().then((o) => setOptions((all) => ({ ...all, [f.name]: o }))).catch((e) => setError(e.message));
      }
    }
  }, [config, me]);

  const all = config.rows ? rows.filter(config.rows) : rows;
  // Date range filter on the first column that holds dates (YYYY-MM-DD).
  const dateKey = config.columns.map(([, k]) => k).find((k) => /^(date|.*Date|day)$/.test(k) && rows.some((r) => /^\d{4}-\d{2}-\d{2}/.test(String(r[k] ?? ''))));
  const inRange = (r: Row) => { if (!dateKey || (!dFrom && !dTo)) return true; const v = String(r[dateKey] ?? '').slice(0, 10); return (!dFrom || v >= dFrom) && (!dTo || v <= dTo); };
  const shown = all.filter((r) => inRange(r) &&
    Object.values(r).join(' ').toLowerCase().includes(query.toLowerCase()) &&
    Object.entries(filter).every(([k, v]) => !v || r[k] === v));
  const pages = Math.max(1, Math.ceil(shown.length / PAGE));
  const cur = Math.min(page, pages - 1);
  const visible = shown.slice(cur * PAGE, cur * PAGE + PAGE);
  const totals = config.columns.map(([, k]) => (SUMMABLE.includes(k) ? shown.reduce((a, r) => a + Number(r[k] ?? 0), 0) : null));
  const hasTotals = shown.length > 1 && totals.some((t) => t !== null);
  const right = (k: string) => (MONEY.includes(k) ? ' text-right tabular-nums' : '');
  const fields = config.fields.filter((f) => (!f.show || f.show(me)) && (editing === 'new' ? !f.editOnly : !f.createOnly));

  function open(target: Row | 'new' | null) {
    setEditing(target); setError(''); setDuplicate(null);
  }

  async function save(body: Record<string, unknown>) {
    setBusy(true); setError(''); setDuplicate(null);
    try {
      if (editing === 'new') await api(config.path, 'POST', body);
      else await api(`${config.path}/${(editing as Row).id}`, 'PATCH', body);
      setEditing(null);
      setSaved('Saved'); setTimeout(() => setSaved(''), 3000);
      await load();
    } catch (e) {
      const message = (e as Error).message;
      setError(message);
      if (message.startsWith('Possible duplicate')) setDuplicate(body);
    }
    setBusy(false);
  }

  function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const body: Record<string, unknown> = editing === 'new' ? { ...config.preset } : {};
    for (const f of fields) {
      const value = String(data.get(f.name) ?? '').trim();
      const typed = f.name === 'isActive' ? value === 'true' : value;
      if (editing === 'new') {
        if (value) body[f.name] = typed;
      } else if (value !== String((editing as Row)[f.name] ?? '')) {
        // Only changed fields are sent; clearing an optional field removes it.
        body[f.name] = value ? typed : null;
      }
    }
    save(body);
  }

  const input = (f: FormField) => {
    const initial = editing === 'new' ? (f.initial ?? '') : String((editing as Row)[f.name] ?? '');
    const list = typeof f.options === 'function' ? options[f.name] : f.options;
    if (f.options) {
      return (
        // The key remounts the list once its options arrive, so the saved value is selected.
        <select key={list?.length ?? 0} name={f.name} required={f.required} defaultValue={initial} className="input">
          {f.name !== 'isActive' && <option value="">{f.required ? 'Select' : 'None'}</option>}
          {list?.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      );
    }
    return <input name={f.name} type={f.type ?? 'text'} step="any" min={f.type === 'number' ? 0 : undefined} required={f.required} defaultValue={initial} className="input" />;
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <input className="input max-w-xs" placeholder="Search" aria-label="Search" value={query} onChange={(e) => { setQuery(e.target.value); setPage(0); }} />
        {dateKey && <><input type="date" className="input w-auto" aria-label="From date" title="From date" value={dFrom} onChange={(e) => { setDFrom(e.target.value); setPage(0); }} /><input type="date" className="input w-auto" aria-label="To date" title="To date" value={dTo} onChange={(e) => { setDTo(e.target.value); setPage(0); }} /></>}
        {config.filters?.map((key) => (
          <select key={key} aria-label={key} className="input w-auto capitalize" value={filter[key] ?? ''} onChange={(e) => { setFilter({ ...filter, [key]: e.target.value }); setPage(0); }}>
            <option value="">All: {key}</option>
            {[...new Set(all.map((r) => r[key]).filter(Boolean) as string[])].sort().map((v) => <option key={v} value={v}>{words[v] ?? v}</option>)}
          </select>
        ))}
        <ExportBar name={config.exportName ?? config.path.replace(/\W+/g, '-').replace(/^-|-$/g, '')} disabled={!shown.length} header={config.columns.map(([h]) => h)} rows={shown.map((r) => config.columns.map(([, k]) => { const v = r[k]; return typeof v === 'number' ? v : MONEY.includes(k) && v !== null && v !== undefined && v !== '' && !Number.isNaN(Number(v)) ? Number(v) : show(k, v); }))} />
        {config.addLabel && config.canCreate(me) && <button className="btn" onClick={() => open(editing ? null : 'new')}>{editing ? 'Close' : config.addLabel}</button>}
      </div>
      {error && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p>}
      {saved && <p role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-900">{saved}</p>}
      {duplicate && <button className="btn" onClick={() => save({ ...duplicate, confirmDuplicate: true })}>Save anyway</button>}
      {editing && (
        <form key={editing === 'new' ? 'new' : editing.id} onSubmit={submit} className="card grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {fields.map((f) => <label key={f.name}><span className="label">{f.label}{f.required && ' *'}</span>{input(f)}</label>)}
          <div className="col-span-full"><button className="btn" disabled={busy}>Save</button></div>
        </form>
      )}
      {acting && <AskDialog action={acting.action} row={acting.row} onClose={() => setActing(null)} onDone={(m) => { setActing(null); setSaved(m); setTimeout(() => setSaved(''), 3000); load(); }} />}
      <div className="overflow-x-auto rounded-xl border border-stone-200 bg-white">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-stone-200 bg-stone-50 text-stone-600">
            <tr>{config.columns.map(([h, k]) => <th key={h} className={`whitespace-nowrap px-4 py-3 font-medium${right(k)}`}>{h}</th>)}<th /></tr>
          </thead>
          <tbody>
            {visible.map((r) => (
              <tr key={r.id} className="whitespace-nowrap border-t border-stone-100 transition-colors hover:bg-emerald-50/50">
                {config.columns.map(([h, k], i) => <td key={h} className={`px-3.5 py-3${right(k)}`}>{i === 0 && config.link?.(r) ? <Link className="font-semibold text-emerald-800 underline decoration-emerald-800/30 underline-offset-2 hover:decoration-emerald-800" href={config.link(r)!}>{show(k, r[k])}</Link> : cellText(k, r)}</td>)}
                <td className="px-4">{config.canEdit?.(me) && <button className="font-semibold text-emerald-800 hover:underline" onClick={() => open(r)}>Edit</button>}{config.rowActions?.filter((a) => (!a.show || a.show(r)) && (!a.permission || me.isOwner || me.permissions.includes(a.permission))).map((a) => a.href
                  ? <a key={a.label} className="ml-3 font-semibold text-emerald-800 hover:underline" href={`/api/v1${a.href(r)}`} target="_blank" rel="noreferrer">{a.label}</a>
                  : <button key={a.label} className="ml-3 font-semibold text-emerald-800 hover:underline" onClick={() => { setError(''); a.ask ? setActing({ action: a, row: r }) : (!a.confirm || window.confirm(a.confirm)) && api(a.path!(r), a.method ?? 'POST', a.fixed?.(r) ?? {}).then(() => { setSaved(a.done ?? 'Done'); setTimeout(() => setSaved(''), 3000); return load(); }).catch((e) => setError(e.message)); }}>{a.label}</button>)}{config.rowAction && config.rowAction.show(r) && me && (me.isOwner || me.permissions.includes(config.rowAction.permission)) && <button className="text-emerald-800 underline" onClick={() => api(config.rowAction!.path(r), 'POST', {}).then(load).catch((e) => setError(e.message))}>{config.rowAction.label}</button>}</td>
              </tr>
            ))}
            {!shown.length && <tr><td colSpan={config.columns.length + 1} className="px-4 py-10 text-center text-stone-500">{!loaded ? 'Loading…' : query || Object.values(filter).some(Boolean) ? 'Nothing matches your search' : 'No records yet'}</td></tr>}
          </tbody>
          {hasTotals && <tfoot><tr className="border-t-2 border-stone-300 bg-stone-50 font-semibold">{config.columns.map(([h, k], i) => <td key={h} className={`px-4 py-3${right(k)}`}>{totals[i] !== null ? `₹${(Math.round((totals[i] as number) * 100) / 100).toLocaleString('en-IN')}` : i === 0 ? 'Total' : ''}</td>)}<td /></tr></tfoot>}
        </table>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-stone-600">
        <span>{shown.length} {shown.length === 1 ? 'record' : 'records'}</span>
        {pages > 1 && <span className="flex items-center gap-2">
          <button className="chip disabled:opacity-40" disabled={cur === 0} onClick={() => setPage(cur - 1)}>Previous</button>
          <span>Page {cur + 1} of {pages}</span>
          <button className="chip disabled:opacity-40" disabled={cur >= pages - 1} onClick={() => setPage(cur + 1)}>Next</button>
        </span>}
      </div>
    </div>
  );
}
