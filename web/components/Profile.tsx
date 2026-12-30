'use client';
import { useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { Avatar } from './Avatar';
import { useMe } from './AuthContext';
import { HrPanel } from './HrPanel';

type P = { id: string; code: string; name: string; mobile: string; email: string | null; designation: string | null; department: string | null; aadhaarNumber: string; panNumber: string; photoVersion: number | null };

/** Crops to a centred square and shrinks to 256 px, so the upload stays small. */
async function shrink(file: File): Promise<string> {
  const bmp = await createImageBitmap(file);
  const side = Math.min(bmp.width, bmp.height);
  const c = document.createElement('canvas'); c.width = c.height = 256;
  c.getContext('2d')!.drawImage(bmp, (bmp.width - side) / 2, (bmp.height - side) / 2, side, side, 0, 0, 256, 256);
  for (const q of [0.85, 0.7, 0.55, 0.4]) {
    const url = c.toDataURL('image/jpeg', q);
    if ((url.length * 3) / 4 < 60_000) return url;
  }
  throw new Error('This picture is too detailed to shrink. Try another one.');
}

export function Profile() {
  const me = useMe();
  const [p, setP] = useState<P | null>(null);
  const [aadhaar, setAadhaar] = useState(''); const [pan, setPan] = useState('');
  const [error, setError] = useState(''); const [msg, setMsg] = useState('');
  const file = useRef<HTMLInputElement>(null);
  useEffect(() => { api<P>('/profile').then((r) => { setP(r); setAadhaar(r.aadhaarNumber); setPan(r.panNumber); }).catch((e) => setError(e.message)); }, []);
  if (!p) return <p>{error || 'Loading…'}</p>;

  async function pick(f?: File) {
    if (!f) return; setError(''); setMsg('');
    try {
      const r = await api<{ photoVersion: number }>('/profile/photo', 'PUT', { image: await shrink(f) });
      setP({ ...p!, photoVersion: r.photoVersion }); setMsg('Picture updated. It appears everywhere after you reload.');
    } catch (e) { setError((e as Error).message || 'Could not use that file. Choose a JPEG, PNG or WebP picture.'); }
    if (file.current) file.current.value = '';
  }
  async function remove() {
    setError(''); setMsg('');
    try { await api('/profile/photo', 'DELETE'); setP({ ...p!, photoVersion: null }); setMsg('Picture removed'); } catch (e) { setError((e as Error).message); }
  }
  async function save(e: React.FormEvent) {
    e.preventDefault(); setError(''); setMsg('');
    try { const r = await api<P>('/profile', 'PATCH', { aadhaarNumber: aadhaar, panNumber: pan }); setP(r); setAadhaar(r.aadhaarNumber); setPan(r.panNumber); setMsg('Details saved'); } catch (err) { setError((err as Error).message); }
  }
  return (
    <div className="max-w-3xl space-y-5">
      <h1 className="text-2xl font-semibold">My profile</h1>
      <div className="card flex flex-wrap items-center gap-5">
        <Avatar id={p.id} name={p.name} version={p.photoVersion} size={96} />
        <div className="space-y-2">
          <p className="text-lg font-semibold">{p.name}</p>
          <p className="text-sm text-stone-600">{me.role}{p.designation ? `, ${p.designation}` : ''}. Employee ID {p.code}</p>
          <div className="flex flex-wrap gap-2">
            <input ref={file} type="file" accept="image/jpeg,image/png,image/webp" className="sr-only" id="photo" onChange={(e) => void pick(e.target.files?.[0])} />
            <label htmlFor="photo" className="btn cursor-pointer">{p.photoVersion ? 'Change picture' : 'Add picture'}</label>
            {p.photoVersion && <button className="btn" onClick={() => void remove()}>Remove picture</button>}
          </div>
        </div>
      </div>
      <form onSubmit={save} className="card grid gap-3 sm:grid-cols-2">
        <label><span className="label">Mobile number</span><input className="input" value={p.mobile} disabled /></label>
        <label><span className="label">Email</span><input className="input" value={p.email ?? ''} disabled /></label>
        <label><span className="label">Aadhaar number</span><input className="input" inputMode="numeric" autoComplete="off" placeholder="1234 5678 9012" maxLength={14} value={aadhaar} onChange={(e) => setAadhaar(e.target.value)} /></label>
        <label><span className="label">PAN</span><input className="input uppercase" autoComplete="off" placeholder="ABCDE1234F" maxLength={10} value={pan} onChange={(e) => setPan(e.target.value)} /></label>
        <p className="text-xs text-stone-500 sm:col-span-2">Only you and people who manage employee records can see your full Aadhaar number. Everyone else sees only the last four digits. Name, mobile and email are changed by the Owner.</p>
        <div className="sm:col-span-2"><button className="btn">Save details</button></div>
      </form>
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      {msg && <p role="status" className="text-sm text-emerald-800">{msg}</p>}
      <HrPanel employeeId={p.id} manage={false} />
    </div>
  );
}
