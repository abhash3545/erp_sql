'use client';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { today } from '@/lib/format';
import { ExportBar } from './ExportBar';
import { Grid, Notice, TextField, useLoad } from './opsui';

type Mark = 'P' | 'A' | 'HD' | 'L' | 'LWP' | '';
const marks: [Mark, string][] = [['P', 'Present'], ['A', 'Absent'], ['HD', 'Half day'], ['L', 'Paid leave'], ['LWP', 'Unpaid leave']];
type Day = { date: string; off: string; rows: { employeeId: string; code: string; name: string; status: Mark; onLeave: boolean }[] };

/** One day, everybody, one tap each. Saving sends only what you changed. */
export function AttendanceSheet() {
  const [date, setDate] = useState(today());
  const { data, error, load, setError } = useLoad<Day | null>(`/attendance?date=${date}`, null);
  const [edits, setEdits] = useState<Record<string, Mark>>({});
  const [ok, setOk] = useState(''); const [busy, setBusy] = useState(false);
  useEffect(() => { setEdits({}); }, [date]);
  const current = (id: string, was: Mark) => (id in edits ? edits[id] : was);
  const all = (m: Mark) => setEdits(Object.fromEntries((data?.rows ?? []).filter((r) => !r.onLeave).map((r) => [r.employeeId, m])));

  async function save() {
    setBusy(true); setOk(''); setError('');
    try {
      const entries = Object.entries(edits).map(([employeeId, s]) => ({ employeeId, status: s === '' ? null : s }));
      await api('/attendance', 'PUT', { date, entries }); setEdits({}); setOk(`Saved for ${entries.length} ${entries.length === 1 ? 'person' : 'people'}`); await load();
    } catch (e) { setError((e as Error).message); }
    setBusy(false);
  }
  const rows = data?.rows ?? [];
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-3">
        <TextField label="Date" type="date" value={date} onChange={setDate} />
        <button className="btn-quiet" onClick={() => all('P')}>Everyone present</button>
        <button className="btn" disabled={busy || !Object.keys(edits).length} onClick={save}>Save attendance</button>
        <ExportBar name={`attendance-${date}`} header={['Code', 'Name', 'Status']} rows={rows.map((r) => [r.code, r.name, marks.find((m) => m[0] === current(r.employeeId, r.status))?.[1] ?? 'Not marked'])} />
      </div>
      {data?.off && <p className="rounded-lg border border-maize-200 bg-maize-50 px-3 py-2 text-sm">{data.date} is a {data.off.toLowerCase()}. Nobody needs marking unless they worked.</p>}
      <Notice error={error} ok={ok} />
      <Grid head={['Code', 'Name', 'Attendance']} empty="No employees"
        rows={rows.map((r) => [r.code, r.name, r.onLeave ? <span key="l" className="text-stone-600">On approved leave ({marks.find((m) => m[0] === r.status)?.[1]})</span> :
          <div key="m" className="flex flex-wrap gap-1.5" role="radiogroup" aria-label={`Attendance for ${r.name}`}>
            {marks.map(([k, label]) => <button key={k} type="button" role="radio" aria-checked={current(r.employeeId, r.status) === k} onClick={() => setEdits({ ...edits, [r.employeeId]: current(r.employeeId, r.status) === k ? '' : k })} className={`chip ${current(r.employeeId, r.status) === k ? 'chip-on' : ''}`}>{label}</button>)}
          </div>])} />
    </div>
  );
}

type Sum = { id: string; code: string; name: string; present: number; absent: number; halfDay: number; paidLeave: number; unpaidLeave: number; weeklyOff: number; holidays: number; unmarked: number; payableDays: number | null };
export function AttendanceSummary() {
  const [month, setMonth] = useState(today().slice(0, 7));
  const { data, error } = useLoad<Sum[]>(`/attendance/summary?month=${month}`, []);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-3"><TextField label="Month" type="month" value={month} onChange={setMonth} />
        <ExportBar name={`attendance-summary-${month}`} header={['Code', 'Name', 'Present', 'Absent', 'Half days', 'Paid leave', 'Unpaid leave', 'Weekly offs', 'Holidays', 'Not marked', 'Days payable']} rows={data.map((r) => [r.code, r.name, r.present, r.absent, r.halfDay, r.paidLeave, r.unpaidLeave, r.weeklyOff, r.holidays, r.unmarked, r.payableDays ?? 'Full month'])} /></div>
      <p className="text-sm text-stone-600">Payroll uses the days payable here for anyone who has attendance marked this month. Everyone else is paid the full month.</p>
      <Notice error={error} />
      <Grid head={['Code', 'Name', 'Present', 'Absent', 'Half days', 'Paid leave', 'Unpaid leave', 'Weekly offs', 'Holidays', 'Not marked', 'Days payable']}
        rows={data.map((r) => [r.code, r.name, r.present, r.absent, r.halfDay, r.paidLeave, r.unpaidLeave, r.weeklyOff, r.holidays, r.unmarked ? <span key="u" className="font-semibold text-red-700">{r.unmarked}</span> : 0, <strong key="p">{r.payableDays ?? 'Full month'}</strong>])} />
    </div>
  );
}
