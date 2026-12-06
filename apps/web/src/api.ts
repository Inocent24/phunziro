export class ApiError extends Error {
  constructor(public status: number, message: string, public body: any) {
    super(message);
  }
}

/** The request never reached the server (phone offline, server down). Different from an answer such as 403. */
export class NetworkError extends Error {
  constructor() { super('Could not reach the server'); }
}
export const isNetworkError = (e: unknown) => e instanceof NetworkError;

// ---- connection: is the server reachable right now? Browser online/offline events plus what the last request saw. ----
let reachable = true;
const netListeners = new Set<() => void>();
const netNow = () => reachable && (typeof navigator === 'undefined' || navigator.onLine);
let netSnap = netNow();
function netPush() { const n = netNow(); if (n !== netSnap) { netSnap = n; netListeners.forEach((l) => l()); } }
function setReachable(v: boolean) { reachable = v; netPush(); }
if (typeof window !== 'undefined') {
  window.addEventListener('offline', netPush);
  window.addEventListener('online', () => setReachable(true)); // optimistic: the next request that fails flips it back
}
export const subscribeNet = (cb: () => void) => { netListeners.add(cb); return () => { netListeners.delete(cb); }; };
export const getNetSnapshot = () => netSnap;

let onUnauthorized: () => void = () => {};
export const setUnauthorizedHandler = (fn: () => void) => (onUnauthorized = fn);

/** crypto.randomUUID only exists in secure contexts; phones on the Wi-Fi use plain http, so fall back to getRandomValues. */
export function uuid(): string {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  const b = c.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export async function api<T = any>(path: string, opts: { method?: string; body?: unknown } = {}): Promise<T> {
  const method = opts.method ?? (opts.body !== undefined ? 'POST' : 'GET');
  const write = method !== 'GET';
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers: write ? { 'Content-Type': 'application/json' } : undefined,
      body: write ? JSON.stringify(opts.body ?? {}) : undefined,
      credentials: 'same-origin',
    });
  } catch {
    setReachable(false);
    throw new NetworkError();
  }
  setReachable(true);
  let data: any = null;
  try { data = await res.json(); } catch { /* empty */ }
  if (!res.ok) {
    if (res.status === 401 && !path.startsWith('/auth/')) onUnauthorized();
    throw new ApiError(res.status, data?.error ?? `Request failed (${res.status})`, data);
  }
  return data as T;
}
