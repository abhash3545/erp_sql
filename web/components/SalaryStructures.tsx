'use client';
import { useCallback, useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { can, inr, today } from '@/lib/format';
import { useMe } from './AuthContext';
import { Pill } from './Pill';

type S = { id: string; code: string; name: string; designation: string; status: string; effectiveFrom: string; basic: number; hra: number; otherAllowance: number; gross: number; pfApplicable: boolean; esiApplicable: boolean; professionalTax: number; tdsMonthly: number; uan: string; esiNumber: string; pan: string; bankAccount: string; ifsc: string };
const blank = (s: S) => ({ effectiveFrom: `${today().slice(0, 8)}01`, basic: String(s.basic || ''), hra: String(s.hra || ''), otherAllowance: String(s.otherAllowance || ''), pfApplicable: s.status === 'Set' ? s.pfApplicable : true, esiApplicable: s.esiApplicable,
  professionalTax: String(s.professionalTax || ''), tdsMonthly: String(s.tdsMonthly || ''), uan: s.uan, esiNumber: s.esiNumber, pan: s.pan, bankAccount: s.bankAccount, ifsc: s.ifsc });

export function SalaryStructures() {
  const me = useMe();
  const [rows, setRows] = useState<S[]>([]);
  const [edit, setEdit] = useState<S | null>(null);
  const [f, setF] = useState<ReturnType<typeof blank> | null>(null);
  const [error, setError] = useState(''); const [saved, setSaved] = useState('');
  const load = useCallback(() => api<S[]>('/payroll/salaries').then(setRows).catch((e) => setError(e.message)), []);
  useEffect(() => { load(); }, [load]);
  const mayEdit = can(me, 'payroll.edit');
  const set = (k: string, v: string | boolean) => setF((x) => (x ? { ...x, [k]: v } : x));
  async function save(e: React.FormEvent) {
    e.preventDefault(); if (!edit || !f) return; setError('');
    const n = (v: string) => Number(v || 0); const t = (v: string) => (v.trim() ? v.trim() : null);
    try {
      await api(`/payroll/salaries/${edit.id}`, 'PUT', { effectiveFrom: f.effectiveFrom, basic: n(f.basic), hra: n(f.hra), otherAllowance: n(f.otherAllowance), pfApplicable: f.pfApplicable, esiApplicable: f.esiApplicable,
        professionalTax: n(f.professionalTax), tdsMonthly: n(f.tdsMonthly), uan: t(f.uan), esiNumber: t(f.esiNumber), pan: t(f.pan), bankAccount: t(f.bankAccount), ifsc: t(f.ifsc) });
      setSaved(`Salary saved for ${edit.name}`); setEdit(null); setF(null); load();
    } catch (err) { setError((err as Error).message); }
  }
  const field = (label: string, k: keyof NonNullable<typeof f>, type = 'text', extra: object = {}) => (
    <label><span className="label">{label}</span><input className="input" type={type} value={String(f?.[k] ?? '')} onChange={(e) => set(k, e.target.value)} {...extra} /></label>);
  return (
    <div className="space-y-4">
      {saved && <p role="status" className="text-sm text-emerald-800">{saved}</p>}
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      {edit && f && (
        <form onSubmit={save} className="card grid gap-3 md:grid-cols-4">
          <h2 className="font-semibold md:col-span-4">Salary for {edit.name} ({edit.code})</h2>
          {field('Applies from', 'effectiveFrom', 'date', { required: true })}
          {field('Basic (₹ per month)', 'basic', 'number', { required: true, min: 1, step: '0.01' })}
          {field('House rent allowance (₹)', 'hra', 'number', { min: 0, step: '0.01' })}
          {field('Other allowance (₹)', 'otherAllowance', 'number', { min: 0, step: '0.01' })}
          {field('Professional tax per month (₹)', 'professionalTax', 'number', { min: 0, step: '0.01' })}
          {field('Income tax (TDS) per month (₹)', 'tdsMonthly', 'number', { min: 0, step: '0.01' })}
          <label className="flex items-end gap-2 pb-2 text-sm"><input type="checkbox" checked={f.pfApplicable} onChange={(e) => set('pfApplicable', e.target.checked)} />Provident fund applies</label>
          <label className="flex items-end gap-2 pb-2 text-sm"><input type="checkbox" checked={f.esiApplicable} onChange={(e) => set('esiApplicable', e.target.checked)} />ESI applies</label>
          {field('UAN', 'uan')}{field('ESI number', 'esiNumber')}{field('PAN', 'pan')}{field('Bank account number', 'bankAccount')}{field('IFSC', 'ifsc')}
          <div className="flex items-end gap-2 md:col-span-3"><button className="btn">Save salary</button><button type="button" className="btn" onClick={() => { setEdit(null); setF(null); }}>Cancel</button></div>
          <p className="text-xs text-stone-500 md:col-span-4">A change is added from the date you choose. Earlier months keep their old salary. Professional tax depends on your state slab and monthly pay: enter the amount your CA tells you.</p>
        </form>
      )}
      <div className="card overflow-x-auto p-0">
        <table className="w-full text-left text-sm">
          <thead className="bg-stone-100"><tr>{['Code', 'Name', 'Designation', 'Basic', 'HRA', 'Allowance', 'Gross', 'PF', 'ESI', 'Status', ''].map((h) => <th key={h} className="whitespace-nowrap px-4 py-3 font-medium">{h}</th>)}</tr></thead>
          <tbody>{rows.map((s) => (
            <tr key={s.id} className="border-t border-stone-100">
              <td className="px-4 py-2">{s.code}</td><td className="px-4 py-2">{s.name}</td><td className="px-4 py-2">{s.designation || '—'}</td>
              <td className="px-4 py-2 tabular-nums">{inr(s.basic)}</td><td className="px-4 py-2 tabular-nums">{inr(s.hra)}</td><td className="px-4 py-2 tabular-nums">{inr(s.otherAllowance)}</td><td className="px-4 py-2 font-medium tabular-nums">{inr(s.gross)}</td>
              <td className="px-4 py-2">{s.status === 'Set' ? (s.pfApplicable ? 'Yes' : 'No') : '—'}</td><td className="px-4 py-2">{s.status === 'Set' ? (s.esiApplicable ? 'Yes' : 'No') : '—'}</td>
              <td className="px-4 py-2"><Pill value={s.status === 'Set' ? 'Active' : 'Pending'} label={s.status === 'Set' ? `From ${s.effectiveFrom}` : s.status} /></td>
              <td className="px-4 py-2">{mayEdit && <button className="text-emerald-800 underline" onClick={() => { setEdit(s); setF(blank(s)); setSaved(''); window.scrollTo({ top: 0 }); }}>{s.status === 'Set' ? 'Change salary' : 'Set salary'}</button>}</td>
            </tr>))}
            {!rows.length && <tr><td colSpan={11} className="px-4 py-8 text-center text-stone-500">No employees yet. Add them under Employees first.</td></tr>}</tbody>
        </table>
      </div>
    </div>
  );
}
