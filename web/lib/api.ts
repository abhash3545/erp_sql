export class ApiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

const words = (k: string) => { const t = k.replace(/\.(\d+)\./g, ' line $1 ').replace(/Id$/, '').replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/\./g, ' ').toLowerCase(); return t.charAt(0).toUpperCase() + t.slice(1); };
/** Turns server messages into plain words: "customerId: unknown customer" becomes "Customer: unknown customer". */
export function friendly(status: number, message: string): string {
  if (status >= 500) return 'Something went wrong on our side. Please try again. If it keeps happening, tell your administrator.';
  if (status === 429) return 'Too many attempts. Please wait a minute and try again.';
  if (status === 403 && /forbidden/i.test(message)) return 'You do not have permission to do this.';
  if (message === 'Invalid request') return 'That request could not be understood. Please check what you entered and try again.';
  if (message === 'Record already exists') return 'This already exists. Please check for a duplicate.';
  if (message === 'Record not found') return 'That record no longer exists. Please refresh and try again.';
  if (message === 'Related record constraint failed') return 'This is in use elsewhere, so it cannot be changed or removed.';
  return message.split(/;\s+|\n/).map((part) => { const m = /^([a-z][A-Za-z0-9]*(?:\.[A-Za-z0-9]+)*): (.+)$/.exec(part); return m ? `${words(m[1]!)}: ${m[2]}` : part; }).join('. ');
}

export async function api<T = void>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const res = await fetch(`/api/v1${path}`, {
    method,
    headers: { 'X-Requested-With': 'akela', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  }).catch(() => { throw new ApiError(0, 'Cannot reach the server. Please check your internet connection and try again.'); });
  if (!res.ok) {
    if (res.status === 401 && path !== '/auth/login' && path !== '/auth/me') location.assign('/login/');
    const data = await res.json().catch(() => null);
    throw new ApiError(res.status, friendly(res.status, String(data?.message ?? 'Request failed')));
  }
  const out = (res.status === 204 ? undefined : await res.json()) as T;
  if (method !== 'GET') announce(method, path, out);
  return out;
}

/** Tells the screen that a save went through, so there is a visible confirmation after every entry. */
function announce(method: string, path: string, out: unknown) {
  if (typeof window === 'undefined' || /^\/auth\/(login|logout)/.test(path)) return;
  const no = out && typeof out === 'object' ? (out as { number?: string | number }).number : undefined;
  const verb = /\/approve/.test(path) ? 'Approved' : /\/reject/.test(path) ? 'Rejected' : /\/cancel/.test(path) ? 'Cancelled' : /\/receive/.test(path) ? 'Received' : method === 'DELETE' ? 'Removed' : method === 'POST' ? 'Saved' : 'Changes saved';
  window.dispatchEvent(new CustomEvent('akela:done', { detail: no !== undefined ? `${verb} successfully. Number: ${no}` : `${verb} successfully.` }));
}

/** Lists for modules whose backend is not built yet are genuinely empty. */
export async function list(resource: string): Promise<Record<string, string>[]> {
  if (resource !== 'settings/audit') return [];
  const rows = await api<Record<string, unknown>[]>('/audit');
  return rows.map((r) => ({
    'Date and time': new Date(String(r.at)).toLocaleString('en-IN'),
    User: String(r.user ?? '—'),
    Action: String(r.action),
    Record: String(r.record),
    'Old value': r.oldValue ? JSON.stringify(r.oldValue) : '',
    'New value': r.newValue ? JSON.stringify(r.newValue) : '',
  }));
}
