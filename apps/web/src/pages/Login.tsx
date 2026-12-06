import { FormEvent, useEffect, useState } from 'react';
import { useAuth } from '../auth';
import { ApiError } from '../api';
import { Banner, Field } from '../ui';
import { api } from '../api';
import { phoneInputProps } from '../phone';

/** "Demo Teacher Languages" -> "Teacher · Languages"; a name with no place (the owner) reads "Owner · all campuses". */
const demoLabel = (a: { name: string; campus_name: string | null }) => {
  const [first, ...rest] = a.name.replace(/^Demo\s+/, '').split(/\s+/);
  return `${first} · ${rest.length ? rest.join(' ') : a.campus_name ?? 'all campuses'}`;
};

export default function Login() {
  const { login, demoLogin } = useAuth();
  const [demo, setDemo] = useState<any[]>([]);
  useEffect(() => { api('/demo/accounts').then((r) => setDemo(r.accounts)).catch(() => setDemo([])); }, []);
  const tap = async (id: string) => {
    setBusy(true); setError('');
    try { await demoLogin(id); } catch (err) { setError(err instanceof ApiError ? err.message : 'Cannot reach the server'); }
    setBusy(false);
  };
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setError('');
    try { await login(phone, password); } catch (err) { setError(err instanceof ApiError ? err.message : 'Cannot reach the server'); }
    setBusy(false);
  };
  return (
    <div className="login">
      <h1>Phunziro</h1>
      <p className="muted" style={{ textAlign: 'center' }}>Sign in with your phone number</p>
      <p className="muted small" style={{ textAlign: 'center', marginTop: -8 }}>Phunziro by Centalis</p>
      {demo.length > 0 && (
        <div className="card stack" style={{ marginBottom: 12 }}>
          <h2 style={{ marginBottom: 0 }}>Demo accounts</h2>
          <p className="muted small" style={{ margin: 0 }}>Tap a role to sign in</p>
          {demo.map((a) => (
            <button key={a.id} type="button" className="btn secondary" style={{ width: '100%' }} disabled={busy} onClick={() => tap(a.id)}>
              {demoLabel(a)}
            </button>
          ))}
        </div>
      )}
      <form className="card stack" onSubmit={submit}>
        <Banner>{error}</Banner>
        <Field label="Phone number"><input {...phoneInputProps('Enter a valid Malawi number, e.g. 0991 234 567')} value={phone} onChange={(e) => setPhone(e.target.value)} autoComplete="username" /></Field>
        <Field label="Password"><input type="password" required value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" /></Field>
        <button className="btn" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
      </form>
    </div>
  );
}
