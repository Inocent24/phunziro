import { FormEvent, useState } from 'react';
import { useAuth } from '../auth';
import { ApiError } from '../api';
import { Banner, Field } from '../ui';
import { phoneInputProps } from '../phone';

export default function Login() {
  const { login } = useAuth();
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
      <h1>Centalis School</h1>
      <p className="muted" style={{ textAlign: 'center' }}>Sign in with your phone number</p>
      <form className="card stack" onSubmit={submit}>
        <Banner>{error}</Banner>
        <Field label="Phone number"><input {...phoneInputProps('Enter a valid Malawi number, e.g. 0991 234 567')} value={phone} onChange={(e) => setPhone(e.target.value)} autoComplete="username" /></Field>
        <Field label="Password"><input type="password" required value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" /></Field>
        <button className="btn" disabled={busy}>{busy ? 'Signing in...' : 'Sign in'}</button>
      </form>
    </div>
  );
}
