import { createContext, useCallback, useContext, useEffect, useState, ReactNode } from 'react';
import { api, ApiError, setUnauthorizedHandler } from './api';

export type Role = 'owner' | 'head' | 'bursar' | 'teacher';
export type User = { id: string; full_name: string; phone: string; role: Role; campus_id: string | null };
type Modules = { fees: boolean; attendance: boolean; marks: boolean; messages: boolean };
type Ctx = {
  user: User | null; school: { name: string; motto: string | null } | null; modules: Modules; term: any | null;
  loading: boolean; offline: boolean; canFees: boolean;
  login: (phone: string, password: string) => Promise<void>; demoLogin: (userId: string) => Promise<void>; logout: () => Promise<void>; refresh: () => Promise<void>;
};
const NONE: Modules = { fees: false, attendance: false, marks: false, messages: false };
const AuthCtx = createContext<Ctx>(null as any);
export const useAuth = () => useContext(AuthCtx);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [school, setSchool] = useState<Ctx['school']>(null);
  const [modules, setModules] = useState<Modules>(NONE);
  const [term, setTerm] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [offline, setOffline] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const r = await api('/auth/me');
      setUser(r.user); setSchool(r.school); setModules(r.modules); setTerm(r.current_term); setOffline(false);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) { setUser(null); setOffline(false); } else setOffline(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { setUnauthorizedHandler(() => setUser(null)); refresh(); }, [refresh]);

  const login = async (phone: string, password: string) => {
    await api('/auth/login', { body: { phone, password } });
    await refresh();
  };
  const demoLogin = async (userId: string) => {
    await api('/demo/login', { body: { userId } });
    await refresh();
  };
  const logout = async () => { try { await api('/auth/logout', { method: 'POST' }); } finally { setUser(null); } };
  const canFees = !!user && user.role !== 'teacher' && modules.fees;
  return <AuthCtx.Provider value={{ user, school, modules, term, loading, offline, canFees, login, demoLogin, logout, refresh }}>{children}</AuthCtx.Provider>;
}
