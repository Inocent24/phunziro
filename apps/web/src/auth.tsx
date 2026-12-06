import { createContext, useCallback, useContext, useEffect, useState, ReactNode } from 'react';
import { api, ApiError, isNetworkError, setUnauthorizedHandler } from './api';
import { cacheClear, sessionGet, sessionSet, setOfflineUser } from './offline';

export type Role = 'owner' | 'head' | 'bursar' | 'teacher';
export type User = { id: string; school_id?: string; full_name: string; phone: string; role: Role; campus_id: string | null };
type Modules = { fees: boolean; attendance: boolean; marks: boolean; messages: boolean };
type Ctx = {
  user: User | null; school: { name: string; motto: string | null; term_label: string; class_label: string; hold_reports_until_fees_cleared: boolean } | null; labels: { term: string; class: string }; modules: Modules; term: any | null;
  loading: boolean; offline: boolean; canFees: boolean;
  login: (phone: string, password: string) => Promise<void>; demoLogin: (userId: string) => Promise<void>; logout: () => Promise<void>; refresh: () => Promise<void>;
};
const NONE: Modules = { fees: false, attendance: false, marks: false, messages: false };
const AuthCtx = createContext<Ctx>(null as any);
export const useAuth = () => useContext(AuthCtx);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUserState] = useState<User | null>(null);
  // the offline layer is told first, so cached answers and queued saves always belong to the person on screen
  const setUser = useCallback((u: User | null) => { setOfflineUser(u); setUserState(u); }, []);
  const [school, setSchool] = useState<Ctx['school']>(null);
  const [modules, setModules] = useState<Modules>(NONE);
  const [term, setTerm] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [offline, setOffline] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const r = await api('/auth/me');
      setUser(r.user); setSchool(r.school); setModules(r.modules); setTerm(r.current_term); setOffline(false);
      void sessionSet(r);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) { setUser(null); setOffline(false); void cacheClear(); }
      else {
        // offline: open the app from what this phone remembers of the last sign-in
        const r: any = isNetworkError(e) ? await sessionGet() : null;
        if (r) { setUser(r.user); setSchool(r.school); setModules(r.modules); setTerm(r.current_term); }
        setOffline(true);
      }
    } finally {
      setLoading(false);
    }
  }, [setUser]);

  // a 401 mid-session means the session ended: nothing cached for that person stays on the phone (queued saves do)
  useEffect(() => { setUnauthorizedHandler(() => { setUser(null); void cacheClear(); }); refresh(); }, [refresh, setUser]);

  const login = async (phone: string, password: string) => {
    await api('/auth/login', { body: { phone, password } });
    await refresh();
  };
  const demoLogin = async (userId: string) => {
    await api('/demo/login', { body: { userId } });
    await refresh();
  };
  const logout = async () => { try { await api('/auth/logout', { method: 'POST' }); } finally { setUser(null); void cacheClear(); } };
  const canFees = !!user && user.role !== 'teacher' && modules.fees;
  return <AuthCtx.Provider value={{ user, school, labels: { term: school?.term_label ?? 'Term', class: school?.class_label ?? 'Class' }, modules, term, loading, offline, canFees, login, demoLogin, logout, refresh }}>{children}</AuthCtx.Provider>;
}
