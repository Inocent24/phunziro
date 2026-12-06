import { DependencyList, ReactNode, useCallback, useEffect, useState } from 'react';
import { api, ApiError } from './api';
import { cachedGet } from './offline';

/** Load data from the API; re-runs when deps change. */
export function useLoad<T = any>(path: string | null, deps: DependencyList = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(!!path);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!path) return;
    let live = true;
    setLoading(true);
    api<T>(path).then((d) => { if (live) { setData(d); setError(''); } })
      .catch((e) => { if (live) setError(e instanceof ApiError ? e.message : 'Could not reach the server'); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, tick, ...deps]);
  return { data, error, loading, reload: useCallback(() => setTick((t) => t + 1), []) };
}

/** Run an action with a busy flag and an error message. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = async <T,>(fn: () => Promise<T>): Promise<T | undefined> => {
    setBusy(true); setError('');
    try { return await fn(); } catch (e) { setError(e instanceof ApiError ? e.message : 'Could not reach the server'); } finally { setBusy(false); }
  };
  return { busy, error, run, setError };
}

export const Banner = ({ kind = 'error', children }: { kind?: 'error' | 'ok' | 'info'; children: ReactNode }) =>
  children ? <div className={`banner ${kind}`} role={kind === 'error' ? 'alert' : 'status'}>{children}</div> : null;

export const Loading = () => <div className="loading">Loading...</div>;

export function Field({ label, children, className = '' }: { label: string; children: ReactNode; className?: string }) {
  return <label className={`field ${className}`}><span>{label}</span>{children}</label>;
}

export function Tabs<T extends string>({ tabs, value, onChange }: { tabs: [T, string][]; value: T; onChange: (t: T) => void }) {
  return (
    <div className="tabs" role="tablist">
      {tabs.map(([k, label]) => (
        <button key={k} role="tab" aria-selected={value === k} className={value === k ? 'active' : ''} onClick={() => onChange(k)}>{label}</button>
      ))}
    </div>
  );
}

export const Empty = ({ children }: { children: ReactNode }) => <div className="empty">{children}</div>;

/** Like useLoad, but when the phone is offline it shows the last answer saved on the phone (and says so). */
export function useCachedLoad<T = any>(path: string | null, deps: DependencyList = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(!!path);
  const [fromCache, setFromCache] = useState(false);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!path) { setData(null); return; }
    let live = true;
    setLoading(true);
    cachedGet<T>(path).then((r) => { if (live) { setData(r.data); setFromCache(r.fromCache); setError(''); } })
      .catch((e) => { if (live) { setData(null); setError(e instanceof ApiError ? e.message : 'Cannot reach the server and nothing is saved on this phone for this page yet. Open it once while online.'); } })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, tick, ...deps]);
  return { data, error, loading, fromCache, reload: useCallback(() => setTick((t) => t + 1), []) };
}
