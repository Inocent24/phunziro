import { useEffect, useState } from 'react';
import { api } from '../api';
import { useAuth } from '../auth';
import { Banner, Empty, Field, Loading, useAction, useLoad } from '../ui';
import { fmtDate } from '../format';

const num = (s: string) => s.replace(/[^0-9.]/g, '');

// ---------------------------------------------------------------- subjects and who teaches them
export function SubjectsTab() {
  const { labels } = useAuth();
  const subjects = useLoad('/subjects');
  const streams = useLoad('/streams');
  const [streamId, setStreamId] = useState('');
  const detail = useLoad(streamId ? `/streams/${streamId}/subjects` : null);
  const teachers = useLoad(streamId ? `/teachers?campus_id=${streams.data?.streams.find((s: any) => s.id === streamId)?.campus_id ?? ''}` : null);
  const { busy, error, run } = useAction();
  const [nm, setNm] = useState({ name: '', code: '' });
  const [rows, setRows] = useState<Record<string, { on: boolean; teacher: string; locked: boolean }>>({});
  const [ct, setCt] = useState('');
  const [ok, setOk] = useState('');
  useEffect(() => {
    if (!detail.data || !subjects.data) return;
    const m: typeof rows = {};
    for (const s of subjects.data.subjects) m[s.id] = { on: false, teacher: '', locked: false };
    for (const x of detail.data.subjects) m[x.subject_id] = { on: true, teacher: x.teacher_id ?? '', locked: x.assessments > 0 };
    setRows(m); setCt(detail.data.class_teacher ?? '');
  }, [detail.data, subjects.data]);
  const add = () => run(async () => { await api('/subjects', { body: { name: nm.name, code: nm.code, level: 'both' } }); setNm({ name: '', code: '' }); subjects.reload(); });
  const save = () => run(async () => {
    await api(`/streams/${streamId}/subjects`, { method: 'PUT', body: { class_teacher_id: ct || null, subjects: Object.entries(rows).filter(([, v]) => v.on).map(([subject_id, v]) => ({ subject_id, teacher_id: v.teacher || null })) } });
    setOk('Saved.'); detail.reload();
  });
  return (
    <div className="stack">
      <Banner>{error}</Banner>
      <div className="card">
        <h2>Subjects</h2>
        <div className="row">{subjects.data?.subjects.map((s: any) => <span key={s.id} className="badge">{s.name}{s.code ? ` (${s.code})` : ''}</span>)}</div>
        <div className="form" style={{ marginTop: 10 }}>
          <Field label="New subject"><input value={nm.name} onChange={(e) => setNm({ ...nm, name: e.target.value })} /></Field>
          <Field label="Short code (optional)"><input maxLength={10} value={nm.code} onChange={(e) => setNm({ ...nm, code: e.target.value.toUpperCase() })} /></Field>
          <button className="btn" disabled={busy || nm.name.trim().length < 2} onClick={add}>Add subject</button>
        </div>
      </div>
      <div className="card stack">
        <h2>Who teaches what</h2>
        <Field label={labels.class}><select value={streamId} onChange={(e) => setStreamId(e.target.value)}><option value="">Choose...</option>
          {streams.data?.streams.map((s: any) => <option key={s.id} value={s.id}>{s.class_name} {s.name} ({s.campus_name})</option>)}</select></Field>
        {streamId && (!detail.data || !teachers.data) ? <Loading /> : streamId && <>
          <Banner kind="ok">{ok}</Banner>
          <Field label={`${labels.class} teacher`}><select value={ct} onChange={(e) => setCt(e.target.value)}><option value="">Nobody yet</option>
            {teachers.data.teachers.map((t: any) => <option key={t.id} value={t.id}>{t.full_name}</option>)}</select></Field>
          {Object.keys(rows).length > 0 && subjects.data.subjects.map((s: any) => rows[s.id] && (
            <div className="crow" key={s.id}>
              <label className="check"><input type="checkbox" checked={rows[s.id].on} disabled={rows[s.id].locked} onChange={(e) => setRows({ ...rows, [s.id]: { ...rows[s.id], on: e.target.checked } })} /><strong>{s.name}</strong>{rows[s.id].locked && <span className="muted small"> (has marks, cannot be removed)</span>}</label>
              {rows[s.id].on && <select aria-label={`Teacher for ${s.name}`} value={rows[s.id].teacher} onChange={(e) => setRows({ ...rows, [s.id]: { ...rows[s.id], teacher: e.target.value } })}>
                <option value="">No teacher yet</option>{teachers.data.teachers.map((t: any) => <option key={t.id} value={t.id}>{t.full_name}</option>)}</select>}
            </div>))}
          <button className="btn" disabled={busy} onClick={save}>Save</button>
        </>}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- grading
type Band = { min_percent: string; grade: string; points: string; remark: string };
type Scheme = { id: string | null; name: string; ranking_method: string; best_n: string; compulsory_subject_id: string; bands: Band[] };
const toScheme = (s: any): Scheme => ({ id: s.id, name: s.name, ranking_method: s.ranking_method, best_n: String(s.best_n), compulsory_subject_id: s.compulsory_subject_id ?? '',
  bands: s.bands.map((b: any) => ({ min_percent: String(b.min_percent), grade: b.grade, points: b.points === null ? '' : String(b.points), remark: b.remark ?? '' })) });

export function GradingTab() {
  const schemes = useLoad('/grading-schemes');
  const subjects = useLoad('/subjects');
  const assign = useLoad('/class-assignments');
  const templates = useLoad('/report-templates');
  const [edit, setEdit] = useState<Scheme[]>([]);
  const { busy, error, run } = useAction();
  const [ok, setOk] = useState('');
  useEffect(() => { if (schemes.data) setEdit(schemes.data.schemes.map(toScheme)); }, [schemes.data]);
  const upd = (i: number, p: Partial<Scheme>) => setEdit(edit.map((s, j) => (j === i ? { ...s, ...p } : s)));
  const save = (s: Scheme) => run(async () => {
    const body = { name: s.name, ranking_method: s.ranking_method, best_n: Number(s.best_n) || 6, compulsory_subject_id: s.compulsory_subject_id || null,
      bands: s.bands.map((b) => ({ min_percent: Number(b.min_percent), grade: b.grade, points: b.points === '' ? null : Number(b.points), remark: b.remark || null })) };
    await api(s.id ? `/grading-schemes/${s.id}` : '/grading-schemes', { method: s.id ? 'PUT' : 'POST', body });
    setOk(`Saved ${s.name}.`); schemes.reload();
  });
  const setClass = (id: string, patch: any) => {
    const c = assign.data.classes.find((x: any) => x.id === id);
    return run(async () => { await api(`/classes/${id}/assignment`, { method: 'PUT', body: { grading_scheme_id: c.grading_scheme_id, report_template_id: c.report_template_id, ...patch } }); assign.reload(); });
  };
  if (!schemes.data) return <Loading />;
  return (
    <div className="stack">
      <Banner>{error}</Banner><Banner kind="ok">{ok}</Banner>
      <Banner kind="info">The three schemes that come with the system are starting values: check them against your school's own rules before using them. Every number can be changed.</Banner>
      <div className="card">
        <h2>Which scheme and report card each class uses</h2>
        {assign.data?.classes.map((c: any) => (
          <div className="crow" key={c.id}><div className="l1"><span>{c.name}</span></div>
            <div className="form">
              <Field label="Grading scheme"><select value={c.grading_scheme_id ?? ''} onChange={(e) => setClass(c.id, { grading_scheme_id: e.target.value || null })}>
                <option value="">None</option>{schemes.data.schemes.map((s: any) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field>
              <Field label="Report card"><select value={c.report_template_id ?? ''} onChange={(e) => setClass(c.id, { report_template_id: e.target.value || null })}>
                <option value="">None</option>{templates.data?.templates.map((t: any) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></Field>
            </div></div>))}
      </div>
      {edit.map((s, i) => (
        <div className="card stack" key={s.id ?? 'new'}>
          <h2>{s.id ? s.name : 'New grading scheme'}</h2>
          <div className="form">
            <Field label="Name"><input value={s.name} onChange={(e) => upd(i, { name: e.target.value })} /></Field>
            <Field label="Rank pupils by"><select value={s.ranking_method} onChange={(e) => upd(i, { ranking_method: e.target.value })}>
              <option value="average_percent">Average percent (higher is better)</option><option value="best_six_points">Best subjects' points (lower is better)</option></select></Field>
            {s.ranking_method === 'best_six_points' && <>
              <Field label="How many best subjects count"><input inputMode="numeric" value={s.best_n} onChange={(e) => upd(i, { best_n: num(e.target.value) })} /></Field>
              <Field label="Compulsory subject (optional)"><select value={s.compulsory_subject_id} onChange={(e) => upd(i, { compulsory_subject_id: e.target.value })}>
                <option value="">None</option>{subjects.data?.subjects.map((x: any) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></Field></>}
          </div>
          <div className="table-wrap"><table>
            <thead><tr><th>From %</th><th>Grade</th><th>Points</th><th>Remark</th><th /></tr></thead>
            <tbody>{s.bands.map((b, j) => (
              <tr key={j}>
                <td><input className="cell" inputMode="decimal" aria-label="From percent" value={b.min_percent} onChange={(e) => upd(i, { bands: s.bands.map((x, k) => (k === j ? { ...x, min_percent: num(e.target.value) } : x)) })} /></td>
                <td><input className="cell" aria-label="Grade" maxLength={6} value={b.grade} onChange={(e) => upd(i, { bands: s.bands.map((x, k) => (k === j ? { ...x, grade: e.target.value } : x)) })} /></td>
                <td><input className="cell" inputMode="numeric" aria-label="Points" value={b.points} onChange={(e) => upd(i, { bands: s.bands.map((x, k) => (k === j ? { ...x, points: num(e.target.value) } : x)) })} /></td>
                <td><input className="cell" aria-label="Remark" maxLength={40} value={b.remark} onChange={(e) => upd(i, { bands: s.bands.map((x, k) => (k === j ? { ...x, remark: e.target.value } : x)) })} /></td>
                <td><button className="btn secondary small" aria-label="Remove this grade" onClick={() => upd(i, { bands: s.bands.filter((_, k) => k !== j) })}>X</button></td>
              </tr>))}</tbody>
          </table></div>
          <p className="muted small">A mark gets the highest grade whose "From %" it reaches (for example 74.99 is below a grade that starts at 75). The lowest grade must start at 0. Give points to every grade or to none.</p>
          <div className="row"><button className="btn secondary" onClick={() => upd(i, { bands: [...s.bands, { min_percent: '', grade: '', points: '', remark: '' }] })}>Add a grade</button>
            <button className="btn" disabled={busy} onClick={() => save(s)}>Save scheme</button></div>
        </div>))}
      <button className="btn secondary" onClick={() => setEdit([...edit, { id: null, name: '', ranking_method: 'average_percent', best_n: '6', compulsory_subject_id: '', bands: [{ min_percent: '0', grade: '', points: '', remark: '' }] }])}>Add another scheme</button>
    </div>
  );
}

// ---------------------------------------------------------------- report card templates
const COLS: [string, string][] = [['marks', 'Marks %'], ['grade', 'Grade'], ['points', 'Points'], ['subject_position', 'Position in subject'], ['teacher', 'Teacher initials'], ['remark', 'Remark']];
const OVERALL: [string, string][] = [['average', 'Average'], ['points', 'Points (best subjects)'], ['position', 'Position (x out of n)'], ['attendance', 'Attendance %'], ['change', 'Change since last term']];

export function TemplatesTab() {
  const list = useLoad('/report-templates');
  const [sel, setSel] = useState('');
  const [name, setName] = useState('');
  const [c, setC] = useState<any>(null);
  const { busy, error, run } = useAction();
  const [ok, setOk] = useState('');
  useEffect(() => { if (list.data && !sel && list.data.templates.length) setSel(list.data.templates[0].id); }, [list.data, sel]);
  useEffect(() => { const t = list.data?.templates.find((x: any) => x.id === sel); if (t) { setName(t.name); setC(JSON.parse(JSON.stringify(t.config))); setOk(''); } }, [sel, list.data]);
  if (!list.data || !c) return <Loading />;
  const set = (group: string, key: string, v: any) => setC({ ...c, [group]: { ...c[group], [key]: v } });
  const save = (cfg: any) => run(async () => { await api(`/report-templates/${sel}`, { method: 'PUT', body: { name, config: cfg } }); setOk('Saved.'); list.reload(); });
  const copy = () => run(async () => { const r = await api('/report-templates', { body: { name: `${name} copy`, config: c } }); await list.reload(); setSel(r.template.id); });
  return (
    <div className="stack">
      <Banner>{error}</Banner><Banner kind="ok">{ok}</Banner>
      <div className="card form">
        <Field label="Template"><select value={sel} onChange={(e) => setSel(e.target.value)}>{list.data.templates.map((t: any) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></Field>
        <Field label="Template name"><input value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <button className="btn secondary" disabled={busy} onClick={copy}>Make a copy</button>
      </div>
      <div className="card form">
        <h2 className="full">Top of the card</h2>
        <Field label="School name (empty = the school's name)"><input value={c.header.school_name} onChange={(e) => set('header', 'school_name', e.target.value)} /></Field>
        <Field label="Motto (empty = the school's motto)"><input value={c.header.motto} onChange={(e) => set('header', 'motto', e.target.value)} /></Field>
        <Field label="Address"><input value={c.header.address} onChange={(e) => set('header', 'address', e.target.value)} /></Field>
        <Field label="Logo (optional: a file on this site such as /logo.png)"><input value={c.header.logo_url} placeholder="/logo.png" onChange={(e) => set('header', 'logo_url', e.target.value)} /></Field>
        <Field label="Heading"><input value={c.header.title} onChange={(e) => set('header', 'title', e.target.value)} /></Field>
      </div>
      <div className="card stack">
        <h2>Columns in the subject table</h2>
        {COLS.map(([k, label]) => <label className="check" key={k}><input type="checkbox" checked={c.columns[k]} onChange={(e) => set('columns', k, e.target.checked)} />{label}</label>)}
        <h2>Overall result</h2>
        {OVERALL.map(([k, label]) => <label className="check" key={k}><input type="checkbox" checked={c.overall[k]} onChange={(e) => set('overall', k, e.target.checked)} />{label}</label>)}
        <h2>Comments and extras</h2>
        <label className="check"><input type="checkbox" checked={c.comments.class_teacher} onChange={(e) => set('comments', 'class_teacher', e.target.checked)} />Class teacher's comment</label>
        <label className="check"><input type="checkbox" checked={c.comments.head} onChange={(e) => set('comments', 'head', e.target.checked)} />Head teacher's comment</label>
        <label className="check"><input type="checkbox" checked={c.show_next_term} onChange={(e) => setC({ ...c, show_next_term: e.target.checked })} />Next term starts (taken from the next term's start date)</label>
        <label className="check"><input type="checkbox" checked={c.show_fee_balance} onChange={(e) => setC({ ...c, show_fee_balance: e.target.checked })} />Fee balance line (shown to head teacher and owner only)</label>
        <Field label="Signature lines (one per line, up to 4)"><textarea rows={3} value={c.signatures.join('\n')} onChange={(e) => setC({ ...c, signatures: e.target.value.split('\n').slice(0, 4) })} /></Field>
        <Field label="Footer text (optional)"><input value={c.footer} onChange={(e) => setC({ ...c, footer: e.target.value })} /></Field>
        <button className="btn" disabled={busy || name.trim().length < 2} onClick={() => save({ ...c, signatures: c.signatures.map((x: string) => x.trim()).filter(Boolean) })}>Save template</button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- year-end promotion
export function PromotionTab() {
  const { user, labels } = useAuth();
  const campuses = useLoad('/campuses');
  const [campus, setCampus] = useState(user!.role === 'owner' ? '' : user!.campus_id ?? '');
  const prev = useLoad(campus ? `/promotion/preview?campus_id=${campus}` : null);
  const [map, setMap] = useState<Record<string, string>>({});
  const [excl, setExcl] = useState<Set<string>>(new Set());
  const [open, setOpen] = useState<string | null>(null);
  const { busy, error, run } = useAction();
  const [done, setDone] = useState<any>(null);
  useEffect(() => {
    if (!prev.data) return;
    const m: Record<string, string> = {};
    for (const p of prev.data.plan) m[p.from_stream_id] = p.is_final ? 'graduate' : p.to_stream_id ?? '';
    setMap(m); setExcl(new Set()); setDone(null);
  }, [prev.data]);
  const unmapped = prev.data?.plan.filter((p: any) => p.pupils.length && !map[p.from_stream_id]).length ?? 0;
  const counts = prev.data ? prev.data.plan.reduce((a: any, p: any) => {
    const n = p.pupils.filter((x: any) => !excl.has(x.id)).length;
    if (map[p.from_stream_id] === 'graduate') a.grad += n; else if (map[p.from_stream_id]) a.move += n; return a; }, { grad: 0, move: 0 }) : null;
  const confirmRun = () => run(async () => {
    const mappings = prev.data.plan.filter((p: any) => map[p.from_stream_id]).map((p: any) => ({ from_stream_id: p.from_stream_id, to_stream_id: map[p.from_stream_id] === 'graduate' ? null : map[p.from_stream_id] }));
    setDone(await api('/promotion/confirm', { body: { campus_id: campus, academic_year_id: prev.data.year.id, mappings, excluded_pupil_ids: [...excl] } }));
    prev.reload();
  });
  return (
    <div className="stack">
      <Banner>{error}</Banner>
      <div className="card stack">
        <h2>Year-end promotion</h2>
        <p className="muted small">Each {labels.class.toLowerCase()} moves up to the next one with the same stream name; the last {labels.class.toLowerCase()} graduates. Tick a pupil to keep them where they are (repeaters). Nothing is deleted, and fee balances stay with the pupil. It can be run once per campus for each academic year.</p>
        {user!.role === 'owner' && <Field label="Campus"><select value={campus} onChange={(e) => setCampus(e.target.value)}><option value="">Choose...</option>{campuses.data?.campuses.map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>}
      </div>
      {campus && !prev.data ? <Loading /> : prev.data && <>
        {prev.data.already_run && <Banner kind="info">This campus was already promoted for {prev.data.year.name} on {fmtDate(prev.data.already_run)}.</Banner>}
        {done && <Banner kind="ok">Done: {done.moved} moved up, {done.graduated} graduated, {done.stayed} kept in their {labels.class.toLowerCase()}.</Banner>}
        <div className="card">
          <h2>Preview for {prev.data.year.name}</h2>
          {prev.data.plan.map((p: any) => (
            <div className="crow" key={p.from_stream_id}>
              <div className="l1"><span>{p.class_name} {p.stream_name} <span className="muted small">({p.pupils.length} pupils)</span></span>
                <button className="btn secondary small" onClick={() => setOpen(open === p.from_stream_id ? null : p.from_stream_id)}>{open === p.from_stream_id ? 'Hide pupils' : 'Pupils'}</button></div>
              <Field label="Moves to">
                <select value={map[p.from_stream_id] ?? ''} onChange={(e) => setMap({ ...map, [p.from_stream_id]: e.target.value })}>
                  <option value="">Stays (not promoted)</option><option value="graduate">Graduates (leaves the school)</option>
                  {prev.data.targets.filter((t: any) => t.id !== p.from_stream_id).map((t: any) => <option key={t.id} value={t.id}>{t.label}</option>)}</select></Field>
              {open === p.from_stream_id && p.pupils.map((x: any) => (
                <label className="check" key={x.id}><input type="checkbox" checked={excl.has(x.id)} onChange={(e) => { const n = new Set(excl); if (e.target.checked) n.add(x.id); else n.delete(x.id); setExcl(n); }} />{x.name} <span className="muted small">stays behind (repeats)</span></label>))}
            </div>))}
          {prev.data.plan.length === 0 && <Empty>No classes on this campus.</Empty>}
        </div>
        <div className="card">
          <p><strong>{counts?.move}</strong> pupils move up, <strong>{counts?.grad}</strong> graduate, <strong>{excl.size}</strong> stay behind.{unmapped > 0 ? ` ${unmapped} class(es) are set to stay.` : ''}</p>
          <button className="btn danger" disabled={busy || !!prev.data.already_run || (counts?.move === 0 && counts?.grad === 0)}
            onClick={() => confirm(`Promote ${counts?.move} pupils and graduate ${counts?.grad}? This is recorded and can only be done once for ${prev.data.year.name}.`) && confirmRun()}>Confirm promotion</button>
        </div>
      </>}
    </div>
  );
}
