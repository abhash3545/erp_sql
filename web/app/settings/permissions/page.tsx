'use client';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useMe } from '@/components/AuthContext';
import { api } from '@/lib/api';
import { modules } from '@/lib/modules';
import { can, type Role } from '@/lib/roles';

const actions = ['view', 'create', 'edit', 'approve', 'delete', 'export'];
type RoleRow = { name: string; isOwner: boolean; permissions: string[] };

export default function Permissions() {
  const me = useMe();
  const [rows, setRows] = useState<RoleRow[]>([]);
  const [name, setName] = useState('Sales Executive');
  const [message, setMessage] = useState('');
  useEffect(() => { api<RoleRow[]>('/roles').then(setRows).catch((e) => setMessage(e.message)); }, []);
  const role = rows.find((r) => r.name === name);
  const locked = !me.isOwner || !role || role.isOwner;

  function toggle(p: string) {
    setMessage('');
    setRows(rows.map((r) => r.name !== name ? r : { ...r, permissions: r.permissions.includes(p) ? r.permissions.filter((x) => x !== p) : [...r.permissions, p] }));
  }
  async function save() {
    try {
      await api(`/roles/${encodeURIComponent(name)}/permissions`, 'PUT', { permissions: role!.permissions });
      setMessage('Saved');
    } catch (e) { setMessage((e as Error).message); }
  }

  return (
    <div className="space-y-4">
      <Link href="/settings" className="text-sm text-emerald-800">← Settings</Link>
      <h1 className="text-2xl font-semibold">Roles & permissions</h1>
      <select className="input max-w-xs" aria-label="Role" value={name} onChange={(e) => { setName(e.target.value); setMessage(''); }}>
        {rows.map((r) => <option key={r.name}>{r.name}</option>)}
      </select>
      <div className="card overflow-x-auto p-0">
        <table className="w-full text-sm">
          <thead className="bg-stone-100"><tr><th className="px-4 py-3 text-left">Module</th>{actions.map((a) => <th key={a} className="px-3 capitalize">{a}</th>)}</tr></thead>
          <tbody>
            {Object.entries(modules).map(([key, m]) => (
              <tr key={key} className="border-t border-stone-100">
                <td className="whitespace-nowrap px-4 py-2">{m.title}</td>
                {actions.map((a) => (
                  <td key={a} className="text-center"><input type="checkbox" aria-label={`${a} ${m.title}`} disabled={locked}
                    checked={!!role && (role.isOwner || role.permissions.includes(`${key}.${a}`))} onChange={() => toggle(`${key}.${a}`)} /></td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <button className="btn" disabled={locked} onClick={save}>Save permissions</button>
      {message && <p role="status" className="text-sm">{message}</p>}
      {role && <Preview role={role} />}
    </div>
  );
}

/** What a person in this role will see after signing in, worked out from the ticks above (including changes not saved yet). */
function Preview({ role }: { role: RoleRow }) {
  const user = { role: role.name as Role, isOwner: role.isOwner, permissions: role.permissions };
  const rows = Object.entries(modules).map(([slug, m]) => {
    if (!can(user, slug)) return null;
    const tabs = m.tabs.filter((t) => can(user, slug, t.id)).map((t) => t.title);
    const does = ['create', 'edit', 'approve', 'delete'].filter((a) => role.isOwner || role.permissions.includes(`${slug}.${a}`));
    return tabs.length ? { slug, title: m.title, tabs, does } : null;
  }).filter((r): r is NonNullable<typeof r> => r !== null);
  return (
    <section className="card space-y-2" aria-label={`What ${role.name} can see`}>
      <h2 className="font-semibold">What {role.name} will see</h2>
      <p className="text-sm text-stone-600">Screens in the menu and the tabs inside them. This follows the ticks above, so you can try a change before saving it.</p>
      <ul className="divide-y divide-stone-100 text-sm">
        {rows.map((r) => <li key={r.slug} className="py-2"><p className="font-medium">{r.title}{r.does.length ? <span className="ml-2 font-normal text-stone-600">can {r.does.join(', ')}</span> : <span className="ml-2 font-normal text-stone-600">view only</span>}</p>
          <p className="text-stone-600">{r.tabs.join(' · ')}</p></li>)}
        {!rows.length && <li className="py-2 text-stone-600">This role sees nothing yet.</li>}
      </ul>
    </section>
  );
}
