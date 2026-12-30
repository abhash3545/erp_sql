'use client';
import { useCallback, useEffect, useState } from 'react';
import { api } from '@/lib/api';

type D = Record<string, string>;
type Nominee = { name: string; relationship: string; dateOfBirth: string; purpose: string; sharePercent: string };
type Doc = { id: string; kind: string; title: string; expiryDate: string; sizeBytes: number; status: string | null };
type Emp = { id: string; name: string; code: string };
const KINDS: [string, string][] = [['AADHAAR', 'Aadhaar card'], ['PAN', 'PAN card'], ['OFFER_LETTER', 'Offer letter'], ['DRIVING_LICENCE', 'Driving licence'], ['CANCELLED_CHEQUE', 'Cancelled cheque'], ['OTHER', 'Other']];
const kindName = (k: string) => KINDS.find(([v]) => v === k)?.[1] ?? k;
const empty: Nominee = { name: '', relationship: '', dateOfBirth: '', purpose: 'BOTH', sharePercent: '' };

function Field({ label, children, wide }: { label: string; children: React.ReactNode; wide?: boolean }) {
  return <label className={wide ? 'sm:col-span-2' : ''}><span className="label">{label}</span>{children}</label>;
}

/** Personal, bank, nominee and document sections for one employee. HR-managed boxes appear only when `manage` is true. */
export function HrPanel({ employeeId, manage }: { employeeId: string; manage: boolean }) {
  const [d, setD] = useState<D | null>(null);
  const [nominees, setNominees] = useState<Nominee[]>([]);
  const [docs, setDocs] = useState<Doc[]>([]);
  const [people, setPeople] = useState<Emp[]>([]);
  const [error, setError] = useState(''); const [msg, setMsg] = useState('');
  const [doc, setDoc] = useState({ kind: 'AADHAAR', title: '', expiryDate: '' });
  const base = `/employees/${employeeId}`;

  const loadDocs = useCallback(() => api<Doc[]>(`${base}/documents`).then(setDocs).catch((e) => setError(e.message)), [base]);
  useEffect(() => {
    api<D>(`${base}/details`).then(setD).catch((e) => setError(e.message));
    api<{ name: string; relationship: string; dateOfBirth: string; purpose: string; sharePercent: number }[]>(`${base}/nominees`).then((r) => setNominees(r.map((n) => ({ ...n, sharePercent: String(n.sharePercent) })))).catch(() => undefined);
    void loadDocs();
    if (manage) api<Emp[]>('/employees').then(setPeople).catch(() => undefined);
  }, [base, manage, loadDocs]);
  if (!d) return <p className="text-sm text-red-700">{error || 'Loading…'}</p>;

  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setD({ ...d, [k]: e.target.value });
  const input = (k: string, extra: React.InputHTMLAttributes<HTMLInputElement> = {}) => <input className="input" value={d[k] ?? ''} onChange={set(k)} {...extra} />;
  async function run(fn: () => Promise<unknown>, done: string) { setError(''); setMsg(''); try { await fn(); setMsg(done); } catch (e) { setError((e as Error).message); } }
  const personal = ['dateOfBirth', 'gender', 'bloodGroup', 'uan', 'esiNumber', 'currentAddress', 'permanentAddress', 'emergencyName', 'emergencyRelation', 'emergencyPhone', 'bankHolder', 'bankAccount', 'bankIfsc'];
  const managed = ['joiningDate', 'stage', 'status', 'reportingManagerId', 'exitDate', 'exitReason'];
  const saveDetails = (e: React.FormEvent) => { e.preventDefault(); return run(async () => setD(await api<D>(`${base}/details`, 'PATCH', Object.fromEntries([...personal, ...(manage ? managed : [])].map((k) => [k, d[k] ?? ''])))), 'Details saved'); };
  const saveNominees = (e: React.FormEvent) => { e.preventDefault(); return run(async () => {
    const r = await api<Nominee[]>(`${base}/nominees`, 'PUT', { nominees: nominees.map((n) => ({ name: n.name, relationship: n.relationship, dateOfBirth: n.dateOfBirth, purpose: n.purpose, sharePercent: Number(n.sharePercent) })) });
    setNominees(r.map((n) => ({ ...n, sharePercent: String(n.sharePercent) })));
  }, 'Nominees saved'); };
  const setN = (i: number, k: keyof Nominee, v: string) => setNominees(nominees.map((n, j) => (j === i ? { ...n, [k]: v } : n)));
  const total = (p: string) => nominees.filter((n) => n.purpose === p || n.purpose === 'BOTH').reduce((s, n) => s + (Number(n.sharePercent) || 0), 0);

  async function upload(f?: File) {
    if (!f) return;
    if (f.size > 1024 * 1024) return setError('This file is over 1 MB. Scan at a lower resolution or save it as a smaller PDF.');
    if (!doc.title.trim()) return setError('Type a name for the document first, for example "Driving licence".');
    const file = await new Promise<string>((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result)); r.onerror = () => no(new Error('Could not read the file')); r.readAsDataURL(f); });
    await run(async () => { await api(`${base}/documents`, 'POST', { kind: doc.kind, title: doc.title, expiryDate: doc.expiryDate, file }); setDoc({ ...doc, title: '', expiryDate: '' }); await loadDocs(); }, 'Document added');
  }
  const status = (s: string | null) => s === 'EXPIRED' ? <span className="text-red-700">Expired</span> : s === 'EXPIRING' ? <span className="text-amber-700">Expires soon</span> : null;

  return (
    <div className="space-y-5">
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      {msg && <p role="status" className="text-sm text-emerald-800">{msg}</p>}

      <form onSubmit={saveDetails} className="card grid gap-3 sm:grid-cols-2">
        <h2 className="font-semibold sm:col-span-2">Personal details</h2>
        <Field label="Date of birth">{input('dateOfBirth', { type: 'date' })}</Field>
        <Field label="Gender"><select className="input" value={d.gender} onChange={set('gender')}><option value="">Not given</option><option value="MALE">Male</option><option value="FEMALE">Female</option><option value="OTHER">Other</option></select></Field>
        <Field label="Blood group"><select className="input" value={d.bloodGroup} onChange={set('bloodGroup')}><option value="">Not given</option>{['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'].map((b) => <option key={b}>{b}</option>)}</select></Field>
        <Field label="UAN (provident fund)">{input('uan', { inputMode: 'numeric', maxLength: 12, placeholder: '12 digits' })}</Field>
        <Field label="ESI number">{input('esiNumber', { inputMode: 'numeric', maxLength: 17, placeholder: '10 to 17 digits' })}</Field>
        <Field label="Current address" wide><textarea className="input" rows={2} maxLength={500} value={d.currentAddress} onChange={set('currentAddress')} /></Field>
        <Field label="Permanent address" wide><textarea className="input" rows={2} maxLength={500} value={d.permanentAddress} onChange={set('permanentAddress')} /></Field>
        <h3 className="mt-2 font-semibold sm:col-span-2">Emergency contact</h3>
        <Field label="Name">{input('emergencyName', { maxLength: 100 })}</Field>
        <Field label="Relationship">{input('emergencyRelation', { maxLength: 50 })}</Field>
        <Field label="Mobile number">{input('emergencyPhone', { type: 'tel', maxLength: 10, inputMode: 'numeric' })}</Field>
        <h3 className="mt-2 font-semibold sm:col-span-2">Bank account for salary</h3>
        <Field label="Account holder name">{input('bankHolder', { maxLength: 100 })}</Field>
        <Field label="Account number">{input('bankAccount', { maxLength: 30, autoComplete: 'off' })}</Field>
        <Field label="IFSC">{input('bankIfsc', { maxLength: 11, className: 'input uppercase', placeholder: 'SBIN0001234' })}</Field>
        {manage && (
          <>
            <h3 className="mt-2 font-semibold sm:col-span-2">Employment</h3>
            <Field label="Joining date">{input('joiningDate', { type: 'date' })}</Field>
            <Field label="Stage"><select className="input" value={d.stage} onChange={set('stage')}><option value="PROBATION">Probation</option><option value="CONFIRMED">Confirmed</option><option value="NOTICE_PERIOD">Notice period</option></select></Field>
            <Field label="Status"><select className="input" value={d.status} onChange={set('status')}><option value="ACTIVE">Active</option><option value="ON_LEAVE">On leave</option><option value="LEFT">Left</option></select></Field>
            <Field label="Reports to"><select className="input" value={d.reportingManagerId} onChange={set('reportingManagerId')}><option value="">Nobody</option>{people.filter((p) => p.id !== employeeId).map((p) => <option key={p.id} value={p.id}>{p.name} ({p.code})</option>)}</select></Field>
            <Field label="Last working day">{input('exitDate', { type: 'date' })}</Field>
            <Field label="Reason for leaving">{input('exitReason', { maxLength: 300 })}</Field>
          </>
        )}
        <p className="text-xs text-stone-500 sm:col-span-2">Bank details and UAN are used on payslips and the bank payment sheet when payroll has none of its own. Leave a box empty if it does not apply.</p>
        <div className="sm:col-span-2"><button className="btn">Save details</button></div>
      </form>

      <form onSubmit={saveNominees} className="card space-y-3">
        <h2 className="font-semibold">Nominees for PF and gratuity</h2>
        {nominees.length === 0 && <p className="text-sm text-stone-500">No nominee added yet.</p>}
        {nominees.map((n, i) => (
          <div key={i} className="grid gap-2 sm:grid-cols-6">
            <input aria-label="Nominee name" placeholder="Name" required className="input sm:col-span-2" value={n.name} onChange={(e) => setN(i, 'name', e.target.value)} />
            <input aria-label="Relationship" placeholder="Relationship" required className="input" value={n.relationship} onChange={(e) => setN(i, 'relationship', e.target.value)} />
            <select aria-label="Nominated for" className="input" value={n.purpose} onChange={(e) => setN(i, 'purpose', e.target.value)}><option value="BOTH">PF + gratuity</option><option value="PF">PF only</option><option value="GRATUITY">Gratuity only</option></select>
            <input aria-label="Share percent" placeholder="Share %" required type="number" min="0.01" max="100" step="0.01" className="input" value={n.sharePercent} onChange={(e) => setN(i, 'sharePercent', e.target.value)} />
            <button type="button" className="text-left text-sm text-red-700" onClick={() => setNominees(nominees.filter((_, j) => j !== i))}>Remove</button>
          </div>
        ))}
        <p className="text-xs text-stone-500">PF shares add up to {total('PF')}% and gratuity shares to {total('GRATUITY')}%. Each must be exactly 100% once you name anyone.</p>
        <div className="flex gap-3"><button type="button" className="btn" onClick={() => setNominees([...nominees, empty])} disabled={nominees.length >= 10}>Add nominee</button><button className="btn">Save nominees</button></div>
      </form>

      <div className="card space-y-3">
        <h2 className="font-semibold">Documents</h2>
        {docs.length > 0 && (
          <table className="w-full text-left text-sm"><tbody>
            {docs.map((x) => (
              <tr key={x.id} className="border-t border-stone-100">
                <td className="py-2"><a className="text-emerald-800 underline" href={`/api/v1/documents/${x.id}/file`}>{x.title}</a><span className="ml-2 text-stone-500">{kindName(x.kind)}, {Math.max(1, Math.round(x.sizeBytes / 1024))} KB</span></td>
                <td>{x.expiryDate ? `Valid till ${new Date(x.expiryDate).toLocaleDateString('en-IN')}` : ''} {status(x.status)}</td>
                <td className="text-right"><button className="text-red-700" onClick={() => { if (confirm(`Delete "${x.title}"?`)) void run(async () => { await api(`/documents/${x.id}`, 'DELETE'); await loadDocs(); }, 'Document deleted'); }}>Delete</button></td>
              </tr>
            ))}
          </tbody></table>
        )}
        <div className="grid gap-2 sm:grid-cols-4">
          <select aria-label="Document type" className="input" value={doc.kind} onChange={(e) => setDoc({ ...doc, kind: e.target.value })}>{KINDS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
          <input aria-label="Document name" placeholder="Name, e.g. Driving licence" className="input" maxLength={100} value={doc.title} onChange={(e) => setDoc({ ...doc, title: e.target.value })} />
          <input aria-label="Valid till" type="date" className="input" value={doc.expiryDate} onChange={(e) => setDoc({ ...doc, expiryDate: e.target.value })} />
          <label className="btn cursor-pointer">Choose file<input type="file" className="sr-only" accept="application/pdf,image/jpeg,image/png,image/webp" onChange={(e) => { void upload(e.target.files?.[0]); e.target.value = ''; }} /></label>
        </div>
        <p className="text-xs text-stone-500">PDF, JPEG, PNG or WebP, up to 1 MB each and 20 per person. Add a "valid till" date for licences and the dashboard will remind you 30 days before it ends. Only you and people who manage employee records can open these files.</p>
      </div>
    </div>
  );
}
