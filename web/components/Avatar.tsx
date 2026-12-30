'use client';
import { useState } from 'react';

/** Picture if the person has one, otherwise their initials. */
export function Avatar({ id, name, version, size = 36 }: { id: string; name: string; version: number | null; size?: number }) {
  const [broken, setBroken] = useState(false);
  const initials = name.split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase();
  const style = { width: size, height: size, fontSize: size * 0.38 };
  if (version && !broken) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={`/api/v1/employees/${id}/photo?v=${version}`} alt="" style={style} className="shrink-0 rounded-full bg-stone-200 object-cover" onError={() => setBroken(true)} />;
  }
  return <span style={style} className="grid shrink-0 place-items-center rounded-full bg-emerald-800 font-semibold text-white">{initials}</span>;
}
