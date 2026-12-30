'use client';
import { useCallback, useEffect, useState } from 'react';
import { api } from '@/lib/api';
import type { Option } from '@/lib/resources';

export const money = (n: unknown) => `₹${Number(n ?? 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Loads a list or object from the API and lets the screen reload it. */
export function useLoad<T>(path: string | null, initial: T) {
  const [data, setData] = useState<T>(initial);
  const [error, setError] = useState('');
  const [loaded, setLoaded] = useState(false);
  const load = useCallback(() => {
    if (!path) return Promise.resolve();
    return api<T>(path).then((d) => { setData(d); setError(''); }).catch((e) => setError(e.message)).finally(() => setLoaded(true));
  }, [path]);
  useEffect(() => { load(); }, [load]);
  return { data, error, loaded, load, setError };
}

export function useOptions(path: string, label: (r: Record<string, string>) => string) {
  const [o, setO] = useState<Option[]>([]);
  useEffect(() => { api<(Record<string, string> & { id: string })[]>(path).then((rows) => setO(rows.map((r) => ({ value: r.id, label: label(r) })))).catch(() => setO([])); }, [path]); // eslint-disable-line react-hooks/exhaustive-deps
  return o;
}

export function Notice({ error, ok }: { error?: string; ok?: string }) {
  return <>
    {error && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p>}
    {ok && <p role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-900">{ok}</p>}
  </>;
}

export function Select({ label, value, onChange, options, none = 'Select', required }: { label: string; value: string; onChange: (v: string) => void; options: Option[]; none?: string; required?: boolean }) {
  return <label><span className="label">{label}{required && ' *'}</span>
    <select className="input" value={value} onChange={(e) => onChange(e.target.value)} required={required}><option value="">{none}</option>{options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select></label>;
}

export function TextField({ label, value, onChange, type = 'text', required, placeholder }: { label: string; value: string; onChange: (v: string) => void; type?: string; required?: boolean; placeholder?: string }) {
  return <label><span className="label">{label}{required && ' *'}</span><input className="input" type={type} step="any" value={value} placeholder={placeholder} required={required} onChange={(e) => onChange(e.target.value)} /></label>;
}

export function Grid({ head, rows, empty = 'Nothing to show' }: { head: string[]; rows: React.ReactNode[][]; empty?: string }) {
  return (
    <div className="overflow-x-auto rounded-xl border border-stone-200 bg-white">
      <table className="w-full text-left text-sm">
        <thead className="border-b border-stone-200 bg-stone-50 text-stone-600"><tr>{head.map((h) => <th key={h} className="whitespace-nowrap px-4 py-3 font-medium">{h}</th>)}</tr></thead>
        <tbody>
          {rows.map((r, i) => <tr key={i} className="whitespace-nowrap border-t border-stone-100">{r.map((c, j) => <td key={j} className="px-4 py-2.5">{c}</td>)}</tr>)}
          {!rows.length && <tr><td colSpan={head.length} className="px-4 py-10 text-center text-stone-500">{empty}</td></tr>}
        </tbody>
      </table>
    </div>
  );
}
