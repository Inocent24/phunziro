import { FormEvent, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api } from '../api';
import { useAuth } from '../auth';
import { Banner, Field, Loading, useAction, useLoad } from '../ui';
import { phoneInputProps } from '../phone';
import { todayLocal } from '../format';

type G = { name: string; phone: string; relationship: string; has_whatsapp: boolean; messages_opt_out: boolean };
const blankG = (): G => ({ name: '', phone: '', relationship: '', has_whatsapp: false, messages_opt_out: false });

export default function PupilForm() {
  const { id } = useParams();
  const nav = useNavigate();
  const { user } = useAuth();
  const streams = useLoad('/streams');
  const existing = useLoad(id ? `/pupils/${id}` : null);
  const { busy, error, run } = useAction();
  const [f, setF] = useState({ admission_no: '', first_name: '', last_name: '', sex: 'female', date_of_birth: '', stream_id: '', admitted_on: todayLocal(), notes: '' });
  const [gs, setGs] = useState<G[]>([blankG()]);
  useEffect(() => {
    const p = existing.data?.pupil;
    if (!p) return;
    setF({ admission_no: p.admission_no, first_name: p.first_name, last_name: p.last_name, sex: p.sex, date_of_birth: p.date_of_birth ?? '', stream_id: p.stream_id, admitted_on: p.admitted_on, notes: p.notes ?? '' });
    setGs(existing.data.guardians.map((g: any) => ({ name: g.name, phone: g.phone, relationship: g.relationship ?? '', has_whatsapp: !!g.has_whatsapp, messages_opt_out: !!g.messages_opt_out })));
  }, [existing.data]);
  if (user!.role !== 'owner' && user!.role !== 'head') return <Banner>You are not allowed to add or edit pupils.</Banner>;
  if (id && existing.loading) return <Loading />;
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  const setG = (i: number, k: keyof G, v: string | boolean) => setGs(gs.map((g, j) => (j === i ? { ...g, [k]: v } : g)));
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const guardians = gs.map((g, i) => ({ name: g.name, phone: g.phone, relationship: g.relationship, is_primary: i === 0, has_whatsapp: g.has_whatsapp, messages_opt_out: g.messages_opt_out }));
    const body: any = { first_name: f.first_name, last_name: f.last_name, sex: f.sex, date_of_birth: f.date_of_birth, notes: f.notes, admission_no: f.admission_no, guardians };
    if (!id) { body.stream_id = f.stream_id; body.admitted_on = f.admitted_on; }
    const r = await run(() => (id ? api(`/pupils/${id}`, { method: 'PATCH', body }) : api('/pupils', { body })));
    if (r) nav(`/pupils/${r.pupil.id}`);
  };
  return (
    <form className="stack" onSubmit={submit}>
      <h1>{id ? 'Edit pupil' : 'Add a pupil'}</h1>
      <Banner>{error}</Banner>
      <div className="card form">
        <Field label="First name"><input required value={f.first_name} onChange={set('first_name')} /></Field>
        <Field label="Last name"><input required value={f.last_name} onChange={set('last_name')} /></Field>
        <Field label="Sex"><select value={f.sex} onChange={set('sex')}><option value="female">Girl</option><option value="male">Boy</option></select></Field>
        <Field label="Date of birth (optional)"><input type="date" value={f.date_of_birth} onChange={set('date_of_birth')} /></Field>
        <Field label={id ? 'Admission number' : 'Admission number (leave empty for the next one)'}><input value={f.admission_no} onChange={set('admission_no')} required={!!id} /></Field>
        {!id && <Field label="Admitted on"><input type="date" value={f.admitted_on} onChange={set('admitted_on')} /></Field>}
        {!id && <Field label="Class and stream" className="full">
          <select required value={f.stream_id} onChange={set('stream_id')}><option value="">Choose…</option>
            {streams.data?.streams.map((s: any) => <option key={s.id} value={s.id}>{s.class_name} {s.name} ({s.campus_name})</option>)}</select></Field>}
        <Field label="Notes (optional)" className="full"><textarea value={f.notes} onChange={set('notes')} /></Field>
      </div>
      <div className="card stack">
        <h2>Parents or guardians</h2>
        <p className="muted small">The first one is the main contact. Fee reminders go to this phone number.</p>
        {gs.map((g, i) => (
          <div className="form" key={i}>
            <Field label="Name"><input required value={g.name} onChange={(e) => setG(i, 'name', e.target.value)} /></Field>
            <Field label="Phone"><input {...phoneInputProps('Enter a valid Malawi number, e.g. 0991 234 567')} value={g.phone} onChange={(e) => setG(i, 'phone', e.target.value)} /></Field>
            <Field label="Relationship"><input value={g.relationship} placeholder="Mother, Father, Uncle…" onChange={(e) => setG(i, 'relationship', e.target.value)} /></Field>
            <label className="check"><input type="checkbox" checked={g.has_whatsapp} onChange={(e) => setG(i, 'has_whatsapp', e.target.checked)} /><span>Has WhatsApp</span></label>
            <label className="check"><input type="checkbox" checked={g.messages_opt_out} onChange={(e) => setG(i, 'messages_opt_out', e.target.checked)} /><span>No messages (asked not to be contacted)</span></label>
            {gs.length > 1 && <button type="button" className="btn secondary small" onClick={() => setGs(gs.filter((_, j) => j !== i))}>Remove</button>}
          </div>
        ))}
        {gs.length < 4 && <button type="button" className="btn secondary" onClick={() => setGs([...gs, blankG()])}>Add another guardian</button>}
      </div>
      <div className="row"><button className="btn" disabled={busy}>{busy ? 'Saving…' : 'Save pupil'}</button><Link className="btn secondary" to={id ? `/pupils/${id}` : '/pupils'}>Cancel</Link></div>
    </form>
  );
}
