'use client';
import { useEffect, useState } from 'react';
import { CheckCircle2 } from 'lucide-react';

/** A short green confirmation after every save, so nobody has to wonder whether it went through. */
export function Toast() {
  const [msg, setMsg] = useState('');
  useEffect(() => {
    let t: ReturnType<typeof setTimeout>;
    const on = (e: Event) => { setMsg(String((e as CustomEvent).detail ?? 'Saved successfully.')); clearTimeout(t); t = setTimeout(() => setMsg(''), 4500); };
    window.addEventListener('akela:done', on);
    return () => { window.removeEventListener('akela:done', on); clearTimeout(t); };
  }, []);
  return (
    <div aria-live="polite" role="status" className="pointer-events-none fixed inset-x-0 bottom-4 z-50 flex justify-center px-4">
      {msg && <div className="pointer-events-auto flex items-center gap-2 rounded-xl bg-emerald-800 px-4 py-3 text-sm font-medium text-white shadow-lg"><CheckCircle2 size={18} aria-hidden /> {msg}
        <button type="button" className="ml-2 text-emerald-100 underline" onClick={() => setMsg('')}>Close</button></div>}
    </div>
  );
}
