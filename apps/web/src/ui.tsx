import { DependencyList, ReactNode, useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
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

export const Banner = ({ kind = 'error', children }: { kind?: 'error' | 'ok' | 'info' | 'warn'; children: ReactNode }) =>
  children ? <div className={`banner ${kind}`} role={kind === 'error' ? 'alert' : 'status'}>{children}</div> : null;

/** Grey shapes where the content will be, so the page does not jump when it arrives. No animation. */
export const Loading = ({ rows = 3 }: { rows?: number }) => (
  <div className="skel" role="status" aria-busy="true"><span className="sr-only">Loading…</span>
    {Array.from({ length: rows }, (_, i) => <div key={i} className="skeleton line" style={{ width: `${88 - (i % 3) * 14}%` }} />)}
  </div>
);
export const LoadingTiles = ({ n = 4 }: { n?: number }) => (
  <div className="grid skel" role="status" aria-busy="true"><span className="sr-only">Loading…</span>
    {Array.from({ length: n }, (_, i) => <div key={i} className="stat"><div className="skeleton line" style={{ width: '55%' }} /><div className="skeleton block" /></div>)}
  </div>
);

/** True while the screen matches a media query (for example the phone layout). */
export function useMedia(query: string) {
  const sub = useCallback((cb: () => void) => { const m = window.matchMedia(query); m.addEventListener('change', cb); return () => m.removeEventListener('change', cb); }, [query]);
  return useSyncExternalStore(sub, () => window.matchMedia(query).matches);
}

export function Field({ label, children, className = '' }: { label: string; children: ReactNode; className?: string }) {
  return <label className={`field ${className}`}><span>{label}</span>{children}</label>;
}

/** The open tab lives in the address (?tab=...), so the Back button and a reload keep it. */
export function useTab<T extends string>(allowed: readonly T[], def: T): [T, (t: T) => void] {
  const [sp, setSp] = useSearchParams();
  const raw = sp.get('tab') as T | null;
  const tab = raw && allowed.includes(raw) ? raw : def;
  const set = (t: T) => { const n = new URLSearchParams(sp); if (t === def) n.delete('tab'); else n.set('tab', t); setSp(n); };
  return [tab, set];
}

/** A row of buttons that switch the section below. Plain pressed-state buttons, not ARIA tabs (there is no panel wiring). */
export function Tabs<T extends string>({ tabs, value, onChange }: { tabs: [T, string][]; value: T; onChange: (t: T) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState(false);
  const check = useCallback(() => { const e = ref.current; if (e) setMore(e.scrollWidth - e.clientWidth - e.scrollLeft > 4); }, []);
  useEffect(() => { check(); window.addEventListener('resize', check); return () => window.removeEventListener('resize', check); }, [check, tabs.length]);
  return (
    <div ref={ref} className={`tabs ${more ? 'more' : ''}`} role="group" aria-label="Sections" onScroll={check}>
      {tabs.map(([k, label]) => (
        <button key={k} type="button" aria-pressed={value === k} className={value === k ? 'active' : ''} onClick={() => onChange(k)}>{label}</button>
      ))}
    </div>
  );
}

/** Filters behind one button; what is switched on shows as chips that can be removed one by one. */
export function Filters({ search, children, chips, extra }: { search?: ReactNode; children: ReactNode; chips: { label: string; clear: () => void }[]; extra?: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="filters no-print">
      <div className="row filters-bar">
        {search && <div className="grow">{search}</div>}
        <button type="button" className="btn secondary" aria-expanded={open} aria-controls="filter-panel" onClick={() => setOpen(!open)}>Filters{chips.length ? ` (${chips.length})` : ''}</button>
        {extra}
      </div>
      {chips.length > 0 && <div className="row chips">{chips.map((c) => <button key={c.label} type="button" className="chip" onClick={c.clear} aria-label={`Remove filter ${c.label}`}>{c.label} <span aria-hidden="true">×</span></button>)}</div>}
      {open && <div id="filter-panel" className="card form">{children}</div>}
    </div>
  );
}

/** A section that starts folded, with a one-line summary beside its title. */
export function Fold({ title, summary, open, className = '', children }: { title: string; summary?: ReactNode; open?: boolean; className?: string; children: ReactNode }) {
  return (
    <details className={`card fold ${className}`} open={open}>
      <summary><span className="fold-title">{title}</span>{summary && <span className="muted small fold-sum">{summary}</span>}</summary>
      <div className="fold-body">{children}</div>
    </details>
  );
}

/** An error with a way out: never leave someone on a dead end. */
export const ErrorBack = ({ error, to, label = 'Back' }: { error: string; to: string; label?: string }) => (
  <div className="stack"><Banner>{error}</Banner><div><Link className="btn secondary" to={to}>{label}</Link></div></div>
);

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
