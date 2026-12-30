'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { modules } from '@/lib/modules';
import { can } from '@/lib/roles';
import { useMe } from './AuthContext';

type Target = { title: string; hint: string; url: string; slug: string; tab?: string };

/** Alt + letter jumps to a screen. Letters are matched by key position so they also work on a Mac. */
export const jumps: [string, string, string][] = [
  ['KeyD', 'D', '/'], ['KeyC', 'C', '/customers'], ['KeyO', 'O', '/orders'], ['KeyV', 'V', '/visits'], ['KeyI', 'I', '/invoices'], ['KeyP', 'P', '/payments'],
  ['KeyA', 'A', '/accounts'], ['KeyT', 'T', '/inventory'], ['KeyU', 'U', '/purchases'], ['KeyH', 'H', '/payroll'], ['KeyR', 'R', '/reports'], ['KeyS', 'S', '/settings'],
];
const fkeys: [string, string, string][] = [
  ['F4', 'Vouchers', '/accounts'], ['F6', 'Record payment', '/payments'], ['F7', 'Invoices', '/invoices'], ['F8', 'New order', '/orders/new'], ['F9', 'New purchase bill', '/purchases/new'],
];

const editable = (el: Element | null) => !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || (el as HTMLElement).isContentEditable);
const visible = (el: HTMLElement) => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
const fields = (root: ParentNode) => [...root.querySelectorAll<HTMLElement>('input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=file]):not([disabled]):not([readonly]), select:not([disabled]), textarea:not([disabled])')].filter(visible);

export function Keyboard() {
  const me = useMe();
  const router = useRouter();
  const [palette, setPalette] = useState(false);
  const [help, setHelp] = useState(false);
  const go = (url: string) => { router.push(url); setTimeout(() => window.dispatchEvent(new Event('akela:tab')), 60); };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      const typing = editable(t);
      const mod = e.ctrlKey || e.metaKey;
      if ((mod && e.key.toLowerCase() === 'k') || (e.altKey && e.code === 'KeyG')) { e.preventDefault(); setHelp(false); setPalette((v) => !v); return; }
      if (e.key === 'F1' || (e.key === '?' && !typing && !mod)) { e.preventDefault(); setPalette(false); setHelp((v) => !v); return; }
      if (e.key === 'Escape') {
        if (palette || help) { setPalette(false); setHelp(false); e.preventDefault(); return; }
        const cancel = [...document.querySelectorAll<HTMLButtonElement>('main button')].find((b) => /^(cancel|close|discard)$/i.test(b.textContent?.trim() ?? '') && visible(b));
        if (cancel) { e.preventDefault(); cancel.click(); return; }
        if (typing) (t as HTMLElement).blur();
        return;
      }
      if (palette || help) return;
      if (mod && e.key.toLowerCase() === 's') {
        e.preventDefault();
        const scope = t?.closest('form') ?? document.querySelector('main');
        const save = scope?.querySelector<HTMLButtonElement>('[data-save]:not([disabled])') ?? document.querySelector<HTMLButtonElement>('main [data-save]:not([disabled])') ?? scope?.querySelector<HTMLButtonElement>('button[type=submit]:not([disabled])') ?? document.querySelector<HTMLButtonElement>('main form button:not([type=button]):not([disabled])');
        if (save) save.click();
        return;
      }
      if (mod && e.key === 'Enter') { const f = t?.closest('form'); if (f) { e.preventDefault(); f.requestSubmit(); } return; }
      if (e.altKey && !mod) {
        if (e.code === 'KeyN') {
          const add = [...document.querySelectorAll<HTMLButtonElement>('main button')].find((b) => /^(add|new|record|create|\+)/i.test(b.textContent?.trim() ?? '') && visible(b));
          if (add) { e.preventDefault(); add.click(); setTimeout(() => fields(document.querySelector('main') ?? document)[0]?.focus(), 80); }
          return;
        }
        const j = jumps.find((x) => x[0] === e.code);
        if (j) { const slug = j[2] === '/' ? 'dashboard' : j[2].slice(1); if (can(me, slug)) { e.preventDefault(); go(j[2]); } }
        return;
      }
      const f = fkeys.find((x) => x[0] === e.key);
      if (f && !mod && !e.altKey) { const slug = f[2].split('/')[1] ?? ''; if (can(me, slug)) { e.preventDefault(); go(f[2]); } return; }
      // Enter moves to the next field, like Tally. The last field keeps its normal behaviour.
      if (e.key === 'Enter' && !e.shiftKey && !mod && t && (t.tagName === 'INPUT' || t.tagName === 'SELECT')) {
        const el = t as HTMLInputElement;
        if (['submit', 'button', 'search', 'file'].includes(el.type) || el.getAttribute('role') === 'combobox' || el.hasAttribute('data-enter-native')) return;
        const root = el.closest('form') ?? el.closest('main') ?? document;
        const list = fields(root); const i = list.indexOf(el);
        if (i >= 0 && i < list.length - 1) { e.preventDefault(); const nx = list[i + 1]!; nx.focus(); if (nx instanceof HTMLInputElement && nx.type !== 'date') nx.select?.(); }
        return;
      }
      // Up and Down keep the column when you are inside a line-item table.
      if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && t && t.tagName === 'INPUT' && !mod && !e.altKey && (t as HTMLInputElement).type !== 'number') {
        const cell = t.closest('td'); const row = cell?.parentElement as HTMLTableRowElement | null;
        if (cell && row) {
          const col = [...row.children].indexOf(cell); const other = (e.key === 'ArrowDown' ? row.nextElementSibling : row.previousElementSibling) as HTMLElement | null;
          const target = other?.children[col]?.querySelector<HTMLElement>('input, select');
          if (target) { e.preventDefault(); target.focus(); }
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [palette, help, me, router]); // eslint-disable-line react-hooks/exhaustive-deps

  return <>
    {palette && <Palette close={() => setPalette(false)} go={(u) => { setPalette(false); go(u); }} />}
    {help && <Help close={() => setHelp(false)} />}
  </>;
}

function Palette({ close, go }: { close: () => void; go: (url: string) => void }) {
  const me = useMe();
  const [q, setQ] = useState(''); const [i, setI] = useState(0);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { ref.current?.focus(); }, []);
  const all = useMemo<Target[]>(() => {
    const out: Target[] = [{ title: 'Dashboard', hint: 'Home', url: '/', slug: 'dashboard' }];
    for (const [slug, m] of Object.entries(modules)) {
      if (!can(me, slug)) continue;
      out.push({ title: m.title, hint: 'Screen', url: `/${slug}`, slug });
      for (const t of m.tabs) { if (!can(me, slug, t.id)) continue; out.push({ title: `${m.title} › ${t.title}`, hint: 'Tab', url: t.href ?? `/${slug}?tab=${t.id}`, slug, tab: t.id }); }
    }
    return out;
  }, [me]);
  const shown = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    return all.filter((t) => words.every((w) => t.title.toLowerCase().includes(w))).slice(0, 12);
  }, [all, q]);
  const pick = (t?: Target) => { if (t) go(t.url); };
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-stone-900/40 p-4 pt-[12vh] print:hidden" onMouseDown={close}>
      <div role="dialog" aria-modal="true" aria-label="Go to screen" className="w-full max-w-lg overflow-hidden rounded-xl border border-stone-200 bg-white shadow-xl" onMouseDown={(e) => e.stopPropagation()}>
        <input ref={ref} data-enter-native value={q} onChange={(e) => { setQ(e.target.value); setI(0); }} placeholder="Go to… (type a screen name)" aria-label="Go to screen"
          className="w-full border-b border-stone-200 px-4 py-3 text-base outline-none"
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') { e.preventDefault(); setI((v) => Math.min(v + 1, shown.length - 1)); }
            else if (e.key === 'ArrowUp') { e.preventDefault(); setI((v) => Math.max(v - 1, 0)); }
            else if (e.key === 'Enter') { e.preventDefault(); pick(shown[i]); }
          }} />
        <ul role="listbox" className="max-h-80 overflow-y-auto py-1">
          {shown.map((t, n) => <li key={t.url + t.title} role="option" aria-selected={n === i}>
            <button type="button" onMouseEnter={() => setI(n)} onClick={() => pick(t)} className={`flex w-full items-center justify-between px-4 py-2.5 text-left text-sm ${n === i ? 'bg-emerald-50 text-emerald-900' : ''}`}>
              <span>{t.title}</span><span className="text-xs text-stone-400">{t.hint}</span></button></li>)}
          {!shown.length && <li className="px-4 py-6 text-center text-sm text-stone-500">No screen matches “{q}”.</li>}
        </ul>
        <p className="border-t border-stone-100 px-4 py-2 text-xs text-stone-500">↑ ↓ choose · Enter open · Esc close</p>
      </div>
    </div>
  );
}

function Help({ close }: { close: () => void }) {
  const rows: [string, string][] = [
    ['Ctrl K  or  Alt G', 'Go to any screen (type to search)'], ['Alt + letter', jumps.map((j) => `${j[1]} ${j[2] === '/' ? 'Dashboard' : j[2].slice(1)}`).join(' · ')],
    ['F4 F6 F7 F8 F9', fkeys.map((f) => `${f[0]} ${f[1]}`).join(' · ')], ['Alt N', 'Add or create a new entry on this screen'],
    ['Enter', 'Move to the next field'], ['↑ ↓', 'Same column, next row in a line-item table'], ['Ctrl S', 'Save the form you are on'], ['Ctrl Enter', 'Submit the form'],
    ['Esc', 'Cancel, close, or leave the field'], ['?  or  F1', 'Show this list'],
  ];
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-stone-900/40 p-4 pt-[8vh] print:hidden" onMouseDown={close}>
      <div role="dialog" aria-modal="true" aria-label="Keyboard shortcuts" className="w-full max-w-xl rounded-xl border border-stone-200 bg-white p-5 shadow-xl" onMouseDown={(e) => e.stopPropagation()}>
        <div className="mb-3 flex items-center justify-between"><h2 className="text-lg font-semibold">Keyboard shortcuts</h2><button className="btn-quiet" onClick={close}>Close</button></div>
        <dl className="space-y-2 text-sm">{rows.map(([k, v]) => <div key={k} className="grid grid-cols-[9rem_1fr] gap-3"><dt><kbd className="rounded border border-stone-300 bg-stone-50 px-1.5 py-0.5 font-mono text-xs">{k}</kbd></dt><dd className="text-stone-700">{v}</dd></div>)}</dl>
        <p className="mt-3 text-xs text-stone-500">On a Mac, use Option for Alt and Cmd for Ctrl.</p>
      </div>
    </div>
  );
}
