import { useEffect, useSyncExternalStore } from 'react';
import { api, ApiError, getNetSnapshot, isNetworkError, subscribeNet } from './api';

// Small wrapper over IndexedDB. Two stores: "cache" (last good answer per API path) and "outbox" (saves waiting to reach the server).
// The service worker never caches API answers; this is the only place data is kept for offline use.
const DB_NAME = 'cs-offline';
let dbp: Promise<IDBDatabase> | null = null;
function open(): Promise<IDBDatabase> {
  if (!dbp) {
    dbp = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        req.result.createObjectStore('cache', { keyPath: 'key' });
        req.result.createObjectStore('outbox', { keyPath: 'key' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    dbp.catch(() => { dbp = null; });
  }
  return dbp;
}
async function run<T>(store: 'cache' | 'outbox', mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest | void): Promise<T> {
  const db = await open();
  return new Promise<T>((resolve, reject) => {
    const t = db.transaction(store, mode);
    const r = fn(t.objectStore(store));
    t.oncomplete = () => resolve((r ? (r as IDBRequest).result : undefined) as T);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

// Who is signed in on this phone right now. Cached answers and queued saves are tagged with this user, so they are never mixed between people.
export type OfflineUser = { id: string; school_id?: string };
let me: OfflineUser | null = null;
export function setOfflineUser(u: OfflineUser | null) {
  const changed = (me?.id ?? null) !== (u?.id ?? null);
  me = u ? { id: u.id, school_id: u.school_id } : null;
  if (changed) void refreshCount();
}
const ckey = (path: string) => (me ? `${me.id}|${path}` : null);

export async function cacheSet(path: string, value: unknown) {
  const key = ckey(path);
  if (!key) return;
  try { await run('cache', 'readwrite', (s) => s.put({ key, value, at: Date.now() })); } catch { /* storage full or blocked: ignore */ }
}
export async function cacheGet<T>(path: string): Promise<T | null> {
  const key = ckey(path);
  if (!key) return null;
  try { const r = await run<{ value: T } | undefined>('cache', 'readonly', (s) => s.get(key)); return r ? r.value : null; } catch { return null; }
}
/** The last sign-in on this phone, so the app can open without a connection. One slot; removed with the rest of the cache on sign-out or a 401. */
const SESSION_KEY = '__session';
export async function sessionSet(value: unknown) {
  try { await run('cache', 'readwrite', (s) => s.put({ key: SESSION_KEY, value, at: Date.now() })); } catch { /* ignore */ }
}
export async function sessionGet<T>(): Promise<T | null> {
  try { const r = await run<{ value: T } | undefined>('cache', 'readonly', (s) => s.get(SESSION_KEY)); return r ? r.value : null; } catch { return null; }
}
export async function cacheClear() {
  // the outbox is kept: unsynced work must not be lost by signing out
  try { await run('cache', 'readwrite', (s) => s.clear()); } catch { /* ignore */ }
}

/** GET with a fallback: when the phone cannot reach the server, return the last answer stored on this phone. */
export async function cachedGet<T>(path: string): Promise<{ data: T; fromCache: boolean }> {
  try {
    const data = await api<T>(path);
    void cacheSet(path, data);
    return { data, fromCache: false };
  } catch (e) {
    if (isNetworkError(e)) {
      const c = await cacheGet<T>(path);
      if (c) return { data: c, fromCache: true };
    }
    throw e;
  }
}

// ---- outbox ----
export type OutKind = 'attendance' | 'marks';
// Each queued row remembers who saved it. A row is only ever sent by that same user; other people's rows stay queued untouched.
export type OutRow = { key: string; kind: OutKind; row: any; saved_at: number; user_id?: string; school_id?: string };
export async function outboxPut(kind: OutKind, naturalKey: string, row: any) {
  if (!me) throw new Error('Not signed in');
  await run('outbox', 'readwrite', (s) => s.put({
    key: `${me!.id}|${kind}|${naturalKey}`, kind, saved_at: Date.now(), user_id: me!.id, school_id: me!.school_id,
    row: { ...row, user_id: me!.id, ...(me!.school_id ? { school_id: me!.school_id } : {}) },
  }));
  await refreshCount();
}
async function outboxEvery(): Promise<OutRow[]> {
  try { return await run<OutRow[]>('outbox', 'readonly', (s) => s.getAll()); } catch { return []; }
}
const isMine = (o: OutRow) => !!me && o.user_id === me.id;
/** The signed-in user's own queued rows. */
export async function outboxAll(kind?: OutKind): Promise<OutRow[]> {
  const all = (await outboxEvery()).filter(isMine);
  return kind ? all.filter((x) => x.kind === kind) : all;
}
async function outboxRemove(keys: string[]) {
  if (keys.length) await run('outbox', 'readwrite', (s) => { keys.forEach((k) => s.delete(k)); });
  await refreshCount();
}

// ---- tiny store so the top bar badge and the pages stay in step ----
type State = { pending: number; others: number; rejected: string[]; error: string; syncing?: boolean };
let state: State = { pending: 0, others: 0, rejected: [], error: '' };
const listeners = new Set<() => void>();
function setState(patch: Partial<State>) { state = { ...state, ...patch }; listeners.forEach((l) => l()); }
async function refreshCount() {
  const all = await outboxEvery();
  const mine = all.filter(isMine).length;
  setState({ pending: mine, others: all.length - mine });
}
export const useOutbox = () => useSyncExternalStore((cb) => { listeners.add(cb); return () => { listeners.delete(cb); }; }, () => state);
/** True while the phone can reach the server. Drives the offline pill and the buttons that cannot work without a connection. */
export const useConnection = () => useSyncExternalStore(subscribeNet, getNetSnapshot);
export const clearRejected = () => setState({ rejected: [] });

const ENDPOINT: Record<OutKind, string> = { attendance: '/attendance/sync', marks: '/marks/sync' };
let syncing = false;

/** Sends everything waiting in the outbox. Safe to run again at any time: the server ignores rows it has already got. */
export async function syncOutbox(): Promise<void> {
  if (syncing || typeof navigator !== 'undefined' && !navigator.onLine) return;
  syncing = true;
  setState({ syncing: true, error: '' });
  try {
    for (const kind of ['attendance', 'marks'] as OutKind[]) {
      const rows = (await outboxAll(kind)).filter((o) => o.row.user_id === me?.id); // never another user's rows
      for (let i = 0; i < rows.length; i += 200) {
        const chunk = rows.slice(i, i + 200);
        try {
          const res = await api<{ saved: number; skipped: number; rejected: { client_uuid: string; error: string }[] }>(ENDPOINT[kind], { body: { rows: chunk.map((c) => c.row) } });
          await outboxRemove(chunk.map((c) => c.key));
          if (res.rejected.length) setState({ rejected: [...state.rejected, ...res.rejected.map((r) => `${kind === 'attendance' ? 'Attendance' : 'Marks'}: ${r.error}`)] });
        } catch (e) {
          if (isNetworkError(e)) { setState({ error: 'Still offline.' }); return; }
          if (e instanceof ApiError && (e.status === 401 || e.status === 429 || e.status >= 500)) { setState({ error: e.message }); return; }
          // the server refused the whole batch (for example the module was switched off): drop it and say so
          await outboxRemove(chunk.map((c) => c.key));
          setState({ rejected: [...state.rejected, `${kind === 'attendance' ? 'Attendance' : 'Marks'} not saved: ${(e as Error).message}`] });
        }
      }
    }
  } finally {
    syncing = false;
    setState({ syncing: false });
    await refreshCount();
  }
}

/** Mount once: syncs on start, when the connection comes back, and every 60 s while something is waiting. */
export function useAutoSync(userId: string | null) {
  useEffect(() => {
    if (!userId) return;
    void refreshCount().then(syncOutbox);
    const onOnline = () => void syncOutbox();
    window.addEventListener('online', onOnline);
    const timer = setInterval(() => { if (state.pending > 0) void syncOutbox(); }, 60_000);
    return () => { window.removeEventListener('online', onOnline); clearInterval(timer); };
  }, [userId]);
}

/** After sign-in, while online: keep "My classes", today's registers and the mark grids on the phone for use without a connection. */
export async function prefetchOffline(userId: string, mods: { attendance: boolean; marks: boolean }, today: string) {
  if (!navigator.onLine) return;
  try {
    const mc = await cachedGet<any>('/my-classes');
    const streams: any[] = mc.data.streams.slice(0, 16);
    for (const s of streams) {
      if (mods.attendance) await cachedGet(`/attendance/register?stream_id=${s.id}&date=${today}`).catch(() => null);
      if (mods.marks) for (const sub of s.subjects.filter((x: any) => x.teacher_id === userId)) await cachedGet(`/stream-subjects/${sub.id}/grid`).catch(() => null);
    }
  } catch { /* offline again, or not allowed: nothing to prefetch */ }
}
