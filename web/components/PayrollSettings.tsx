'use client';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { can } from '@/lib/format';
import { useMe } from './AuthContext';

const fields: [string, string, string][] = [
  ['pfEmployeeRate', 'PF employee share (%)', 'step 0.01'], ['pfEmployerRate', 'PF employer share (%)', ''], ['pfWageCeiling', 'PF wage ceiling (₹ per month)', ''],
  ['esiEmployeeRate', 'ESI employee share (%)', ''], ['esiEmployerRate', 'ESI employer share (%)', ''], ['esiGrossLimit', 'ESI applies up to gross (₹ per month)', ''],
];
export function PayrollSettings() {
  const me = useMe();
  const [v, setV] = useState<Record<string, string> | null>(null);
  const [msg, setMsg] = useState('');
  useEffect(() => { api<Record<string, number>>('/payroll/settings').then((r) => setV(Object.fromEntries(Object.entries(r).map(([k, x]) => [k, String(x)])))).catch((e) => setMsg(e.message)); }, []);
  const may = can(me, 'payroll.approve');
  async function save(e: React.FormEvent) {
    e.preventDefault(); setMsg('');
    try { await api('/payroll/settings', 'PUT', Object.fromEntries(Object.entries(v ?? {}).map(([k, x]) => [k, Number(x)]))); setMsg('Saved. New payroll runs use these rates.'); } catch (err) { setMsg((err as Error).message); }
  }
  if (!v) return <p>{msg || 'Loading…'}</p>;
  return (
    <form onSubmit={save} className="card grid max-w-3xl gap-3 md:grid-cols-3">
      {fields.map(([k, l]) => <label key={k}><span className="label">{l}</span><input type="number" step="0.01" min="0" className="input" disabled={!may} value={v[k]} onChange={(e) => setV({ ...v, [k]: e.target.value })} /></label>)}
      <p className="text-sm text-stone-600 md:col-span-3">Default rates are the usual statutory ones. Your CA must confirm the current rates and limits before you rely on them. Only an Accounts Manager or the Owner can change them, and a posted payroll keeps the figures it was calculated with.</p>
      {may && <div className="md:col-span-3"><button className="btn">Save rates</button></div>}
      {msg && <p role="status" className="text-sm md:col-span-3">{msg}</p>}
    </form>
  );
}
