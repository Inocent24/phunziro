import { useState } from 'react';
import { api } from '../api';
import { useAuth } from '../auth';
import { Banner, Field, Loading, useAction, useLoad } from '../ui';
import { ROLE_LABEL } from '../format';
import { phoneInputProps } from '../phone';

const blank = { full_name: '', phone: '', role: 'bursar', campus_id: '', password: '' };

export default function Staff() {
  const { user: me } = useAuth();
  const staff = useLoad('/staff');
  const campuses = useLoad('/campuses');
  const { busy, error, run, setError } = useAction();
  const [form, setForm] = useState(blank);
  const [adding, setAdding] = useState(false);
  const [edit, setEdit] = useState<any>(null);
  const [pwFor, setPwFor] = useState<string | null>(null);
  const [pw, setPw] = useState('');
  const [msg, setMsg] = useState('');
  const campusSelect = (v: string, on: (v: string) => void) => (
    <Field label="Campus"><select required value={v} onChange={(e) => on(e.target.value)}><option value="">Choose…</option>{campuses.data?.campuses.map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
  );
  const create = () => run(async () => {
    await api('/staff', { body: { ...form, campus_id: form.role === 'owner' ? null : form.campus_id } });
    setForm(blank); setAdding(false); setMsg('Account created.'); staff.reload();
  });
  const save = () => run(async () => {
    await api(`/staff/${edit.id}`, { method: 'PATCH', body: { full_name: edit.full_name, phone: edit.phone, role: edit.role, campus_id: edit.role === 'owner' ? null : edit.campus_id } });
    setEdit(null); setMsg('Saved.'); staff.reload();
  });
  const toggle = (s: any) => (!s.is_active || confirm(`Deactivate ${s.full_name}? They can no longer sign in.`)) && run(async () => { await api(`/staff/${s.id}`, { method: 'PATCH', body: { is_active: !s.is_active } }); staff.reload(); });
  const reset = () => run(async () => { await api(`/staff/${pwFor}/password`, { body: { new_password: pw } }); setPwFor(null); setPw(''); setMsg('Password changed. They are signed out everywhere.'); });
  return (
    <div className="stack">
      <div className="row between"><h1>Staff</h1><button className="btn" onClick={() => { setAdding(!adding); setError(''); }}>{adding ? 'Close' : 'Add staff'}</button></div>
      <Banner>{error || staff.error}</Banner>
      <Banner kind="ok">{msg}</Banner>
      {adding && <div className="card form">
        <Field label="Full name"><input value={form.full_name} onChange={(e) => setForm({ ...form, full_name: e.target.value })} /></Field>
        <Field label="Phone (used to sign in)"><input {...phoneInputProps('Enter a valid Malawi number')} value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} /></Field>
        <Field label="Role"><select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}>{Object.entries(ROLE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
        {form.role !== 'owner' && campusSelect(form.campus_id, (v) => setForm({ ...form, campus_id: v }))}
        <Field label="Starting password (8 or more characters)"><input type="text" autoComplete="off" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} /></Field>
        <button className="btn" disabled={busy} onClick={create}>Create account</button>
      </div>}
      {staff.loading && !staff.data ? <Loading /> : (
        <div className="card"><ul className="list">
          {staff.data?.staff.map((s: any) => (
            <li key={s.id}>
              {edit?.id === s.id ? (
                <div className="form" style={{ padding: '10px 0' }}>
                  <Field label="Full name"><input value={edit.full_name} onChange={(e) => setEdit({ ...edit, full_name: e.target.value })} /></Field>
                  <Field label="Phone"><input {...phoneInputProps('Enter a valid Malawi number')} value={edit.phone} onChange={(e) => setEdit({ ...edit, phone: e.target.value })} /></Field>
                  <Field label="Role"><select value={edit.role} onChange={(e) => setEdit({ ...edit, role: e.target.value })}>{Object.entries(ROLE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
                  {edit.role !== 'owner' && campusSelect(edit.campus_id ?? '', (v) => setEdit({ ...edit, campus_id: v }))}
                  <div className="row"><button className="btn small" disabled={busy} onClick={save}>Save</button><button className="btn secondary small" onClick={() => setEdit(null)}>Cancel</button></div>
                </div>
              ) : (
                <div className="staff-row">
                  <div className="main"><div className="name">{s.full_name}{s.id === me?.id && <span className="muted small"> (you)</span>} {!s.is_active && <span className="badge warn">Deactivated</span>}</div>
                    <div className="muted small">{ROLE_LABEL[s.role]} &middot; {s.campus_name ?? 'All campuses'} &middot; {s.phone}</div></div>
                  <div className="row row-actions">
                    <button className="btn secondary small" onClick={() => setEdit({ ...s })}>Edit</button>
                    <button className="btn secondary small" onClick={() => { setPwFor(s.id); setPw(''); }}>Reset password</button>
                    {s.id !== me?.id && <button className={`btn small ${s.is_active ? 'danger-text' : 'secondary'}`} disabled={busy} onClick={() => toggle(s)}>{s.is_active ? 'Deactivate' : 'Reactivate'}</button>}
                  </div>
                </div>
              )}
              {pwFor === s.id && <div className="form" style={{ paddingBottom: 10 }}><Field label="New password (8 or more characters)"><input autoComplete="off" value={pw} onChange={(e) => setPw(e.target.value)} /></Field>
                <div className="row"><button className="btn small" disabled={busy || pw.length < 8} onClick={reset}>Set password</button><button className="btn secondary small" onClick={() => setPwFor(null)}>Cancel</button></div></div>}
            </li>
          ))}
        </ul></div>
      )}
    </div>
  );
}
