'use client';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { useMe } from './AuthContext';

const fields = [['name', 'Company name'], ['gstin', 'GSTIN'], ['address', 'Address'], ['stateCode', 'GST state code'], ['phone', 'Phone'], ['email', 'Email'], ['bankName', 'Bank name (printed on invoices)'], ['bankAccount', 'Bank account number'], ['bankIfsc', 'IFSC code'], ['bankBranch', 'Bank branch'], ['invoiceTerms', 'Terms printed on invoices']] as const;
const optional = ['gstin', 'phone', 'email', 'bankName', 'bankAccount', 'bankIfsc', 'bankBranch', 'invoiceTerms'];
type Data = Record<(typeof fields)[number][0], string | null>;

export function Company() {
  const me = useMe();
  const [company, setCompany] = useState<Data | null>(null);
  const [message, setMessage] = useState('');
  const [flags, setFlags] = useState({ autoInvoice: false, autoDownloadInvoice: false });
  const [logoTick, setLogoTick] = useState(0); const [hasLogo, setHasLogo] = useState(false);
  useEffect(() => { api<Data & { hasLogo: boolean; autoInvoice: boolean; autoDownloadInvoice: boolean }>('/company').then((c) => { setCompany(c); setHasLogo(c.hasLogo); setFlags({ autoInvoice: !!c.autoInvoice, autoDownloadInvoice: !!c.autoDownloadInvoice }); }).catch((e) => setMessage(e.message)); }, []);
  const pickLogo = (f: File | undefined) => {
    if (!f) return;
    if (f.size > 300 * 1024) { setMessage('The logo must be 300 KB or smaller.'); return; }
    const r = new FileReader();
    r.onload = () => api('/company/logo', 'PUT', { image: r.result }).then(() => { setHasLogo(true); setLogoTick((t) => t + 1); setMessage('Logo saved'); }).catch((e) => setMessage(e.message));
    r.readAsDataURL(f);
  };

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const c = company!; const o = (k: keyof Data) => (c[k] ? c[k] : null);
    try {
      await api('/company', 'PATCH', { name: c.name, address: c.address, stateCode: c.stateCode, gstin: o('gstin'), phone: o('phone'), email: o('email'), bankName: o('bankName'), bankAccount: o('bankAccount'), bankIfsc: o('bankIfsc'), bankBranch: o('bankBranch'), invoiceTerms: o('invoiceTerms'), autoInvoice: flags.autoInvoice, autoDownloadInvoice: flags.autoDownloadInvoice });
      setMessage('Saved');
    } catch (err) { setMessage((err as Error).message); }
  }

  if (!company) return <p className="text-sm">{message || 'Loading…'}</p>;
  return (
    <form onSubmit={save} className="card grid max-w-2xl gap-3">
      {fields.map(([key, label]) => (
        <label key={key}><span className="label">{label}</span>
          <input className="input" disabled={!me.isOwner} required={!optional.includes(key)} value={company[key] ?? ''}
            onChange={(e) => { setCompany({ ...company, [key]: e.target.value }); setMessage(''); }} /></label>
      ))}
      <fieldset className="space-y-2 border-t border-stone-200 pt-3" disabled={!me.isOwner}>
        <legend className="label">Invoice automation (both are off until you turn them on)</legend>
        <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={flags.autoInvoice} onChange={(e) => setFlags({ ...flags, autoInvoice: e.target.checked })} />
          <span>Create the invoice automatically when goods are dispatched. If the order has no approved rate, the dispatch still goes through and you are told to create the invoice yourself. Once an invoice exists, a short delivery needs a credit note.</span></label>
        <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={flags.autoDownloadInvoice} onChange={(e) => setFlags({ ...flags, autoDownloadInvoice: e.target.checked })} />
          <span>Download the invoice PDF (all three copies) as soon as it is created. If this is off, a Download button is shown instead.</span></label>
      </fieldset>
      <div className="flex flex-wrap items-center gap-3 border-t border-stone-200 pt-3"><span className="label">Logo on invoices</span>
        {hasLogo && /* eslint-disable-next-line @next/next/no-img-element */ <img src={`/api/v1/company/logo?v=${logoTick}`} alt="Company logo" className="h-12 w-auto rounded border border-stone-200 bg-white p-1" />}
        {me.isOwner && <><label className="btn-quiet cursor-pointer">{hasLogo ? 'Change logo' : 'Upload logo'}<input type="file" accept="image/png,image/jpeg" className="sr-only" onChange={(e) => { pickLogo(e.target.files?.[0]); e.target.value = ''; }} /></label>
          {hasLogo && <button type="button" className="btn-quiet" onClick={() => api('/company/logo', 'DELETE').then(() => { setHasLogo(false); setMessage('Logo removed'); }).catch((e) => setMessage(e.message))}>Remove</button>}</>}
        <span className="text-xs text-stone-500">PNG or JPEG, up to 300 KB.</span></div>
      {me.isOwner && <div><button className="btn">Save company</button></div>}
      {message && <p role="status" className="text-sm">{message}</p>}
    </form>
  );
}
