'use client';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import type { AskField, Option, Row, RowAction } from '@/lib/resources';

const toBase64 = (f: File) => new Promise<string>((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1] ?? ''); r.onerror = () => rej(new Error('Could not read the file')); r.readAsDataURL(f); });

/** Small form shown before a row action that needs a few answers (a reason, a date, an account). */
export function AskDialog({ action, row, onClose, onDone }: { action: RowAction; row: Row; onClose: () => void; onDone: (message: string) => void }) {
  const [options, setOptions] = useState<Record<string, Option[]>>({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    for (const f of action.ask ?? []) if (typeof f.options === 'function') f.options(row).then((o) => setOptions((a) => ({ ...a, [f.name]: o }))).catch((e) => setError(e.message));
  }, [action, row]);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault(); setBusy(true); setError('');
    try {
      const data = new FormData(e.currentTarget); const body: Record<string, unknown> = { ...action.fixed?.(row) };
      for (const f of action.ask as AskField[]) {
        if (f.asFile) { const file = data.get(f.name); if (file instanceof File && file.size) body[f.name] = await toBase64(file); continue; }
        const v = String(data.get(f.name) ?? '').trim();
        if (v) body[f.name] = f.asNumber || f.type === 'number' ? Number(v) : v;
      }
      await api(action.path!(row), action.method ?? 'POST', body);
      onDone(action.done ?? 'Saved');
    } catch (err) { setError((err as Error).message); }
    setBusy(false);
  }

  return (
    <form onSubmit={submit} className="card grid gap-3 border-emerald-700 sm:grid-cols-2 lg:grid-cols-3" aria-label={action.label}>
      <p className="col-span-full font-semibold">{action.label}</p>
      {(action.ask ?? []).map((f) => {
        const list = typeof f.options === 'function' ? options[f.name] : f.options;
        return (
          <label key={f.name}><span className="label">{f.label}{f.required && ' *'}</span>
            {f.options
              ? <select key={list?.length ?? 0} name={f.name} required={f.required} defaultValue={f.initial?.(row) ?? ''} className="input"><option value="">{f.required ? 'Select' : 'None'}</option>{list?.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select>
              : f.asFile ? <input name={f.name} type="file" accept="image/jpeg,image/png" className="input" />
              : <input name={f.name} type={f.type ?? 'text'} step="any" required={f.required} defaultValue={f.initial?.(row) ?? ''} className="input" />}
          </label>
        );
      })}
      {error && <p role="alert" className="col-span-full rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p>}
      <div className="col-span-full flex gap-2"><button className="btn" disabled={busy}>{action.label}</button><button type="button" className="btn-quiet" onClick={onClose}>Cancel</button></div>
    </form>
  );
}
