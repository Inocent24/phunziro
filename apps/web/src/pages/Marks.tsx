import { useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, ApiError, isNetworkError, uuid } from '../api';
import { useAuth } from '../auth';
import { plural } from '../format';
import { Banner, Empty, Field, Loading, useCachedLoad, useLoad } from '../ui';
import { outboxAll, outboxPut, syncOutbox, useOutbox } from '../offline';

/** "My classes": the streams and subjects the signed-in person teaches or class-teaches. Teachers land here. */
export function MyClasses() {
  const { user, labels } = useAuth();
  const { data, error, loading, fromCache } = useCachedLoad('/my-classes');
  if (loading && !data) return <Loading />;
  const streams: any[] = data?.streams ?? [];
  return (
    <div>
      <h1>My {plural(labels.class).toLowerCase()}</h1>
      <Banner>{error}</Banner>
      {fromCache && <Banner kind="info">Offline: showing what this phone saved last time.</Banner>}
      {data && streams.length === 0 && <Empty>{user!.role === 'teacher' ? 'You have not been given any classes yet. Ask the head teacher.' : 'No classes set up yet.'}</Empty>}
      <div className="stack">
        {streams.map((s) => (
          <div className="card" key={s.id}>
            <div className="row between">
              <h2 style={{ marginBottom: 0 }}>{s.class_name} {s.name}</h2>
              <span className="muted small">{s.campus_name} &middot; {s.pupils} pupils</span>
            </div>
            {s.is_class_teacher && <p className="small"><span className="badge">You are the {labels.class.toLowerCase()} teacher</span></p>}
            <div className="row" style={{ margin: '8px 0' }}>
              <Link className="btn secondary small" to="/attendance">Register</Link>
              <Link className="btn secondary small" to={`/results?stream_id=${s.id}`}>Results</Link>
            </div>
            <ul className="list">
              {s.subjects.map((x: any) => (
                <li key={x.id}>
                  {x.mine
                    ? <Link className="item" to={`/marks/${x.id}`}><span className="main"><span className="name">{x.name}</span><br /><span className="muted small">{x.assessments} test{x.assessments === 1 ? '' : 's'} this {labels.term.toLowerCase()}</span></span><span className="btn small">Enter marks</span></Link>
                    : <div className="item"><span className="main"><span className="name">{x.name}</span><br /><span className="muted small">{x.teacher_name ?? 'No teacher yet'}</span></span></div>}
                </li>
              ))}
            </ul>
            {s.subjects.length === 0 && <p className="muted small">No subjects set up for this class yet.</p>}
          </div>
        ))}
      </div>
    </div>
  );
}

const numOnly = (s: string) => { const t = s.replace(/[^0-9.]/g, ''); const i = t.indexOf('.'); return i < 0 ? t : t.slice(0, i + 1) + t.slice(i + 1).replace(/\./g, ''); };
const livePercent = (cells: { score: number | null; max: number; weight: number }[]) => {
  let n = 0, d = 0;
  for (const c of cells) if (c.score !== null) { n += (c.score / c.max) * c.weight; d += c.weight; }
  return d ? Math.round((n / d) * 1000) / 10 : null;
};

export function MarkGrid() {
  const { id } = useParams();
  const { labels } = useAuth();
  const terms = useLoad('/terms');
  const [termId, setTermId] = useState('');
  const path = `/stream-subjects/${id}/grid${termId ? `?term_id=${termId}` : ''}`;
  const { data, error, loading, fromCache, reload } = useCachedLoad(path);
  const outbox = useOutbox();
  const [vals, setVals] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState<{ kind: 'ok' | 'info' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const [nt, setNt] = useState({ name: '', kind: 'test', max_mark: '20', weight: '20' });

  const orig = useMemo(() => {
    const o: Record<string, string> = {};
    if (data) for (const p of data.pupils) for (const a of data.assessments) { const v = p.scores[a.id]; o[`${a.id}|${p.id}`] = v === null || v === undefined ? '' : String(v); }
    return o;
  }, [data]);
  useEffect(() => {
    if (!data) return;
    let live = true;
    (async () => {
      const init = { ...orig };
      for (const o of await outboxAll('marks')) { const k = `${o.row.assessment_id}|${o.row.pupil_id}`; if (k in init) init[k] = o.row.score === null ? '' : String(o.row.score); }
      if (live) setVals(init);
    })();
    return () => { live = false; };
  }, [data, orig]);

  if (loading && !data) return <Loading />;
  if (error) return <Banner>{error}</Banner>;
  const ss = data.stream_subject;
  const canEdit = data.can_edit;
  const bad = (a: any, v: string) => v !== '' && (isNaN(Number(v)) || Number(v) < 0 || Number(v) > a.max_mark || Math.abs(Number(v) * 100 - Math.round(Number(v) * 100)) > 1e-6);
  const changedKeys = Object.keys(vals).filter((k) => vals[k] !== orig[k]);
  const anyBad = data.assessments.some((a: any) => data.pupils.some((p: any) => bad(a, vals[`${a.id}|${p.id}`] ?? '')));

  const save = async () => {
    setBusy(true); setMsg(null);
    const now = new Date().toISOString();
    const rows = changedKeys.map((k) => { const [assessment_id, pupil_id] = k.split('|'); return { client_uuid: uuid(), assessment_id, pupil_id, score: vals[k] === '' ? null : Number(vals[k]), client_ts: now }; });
    const queue = async () => {
      for (const r of rows) await outboxPut('marks', `${r.assessment_id}|${r.pupil_id}`, r);
      setMsg({ kind: 'info', text: 'Saved on this phone, waiting to sync. It will be sent when you are back online.' });
    };
    try {
      if (!navigator.onLine) await queue();
      else {
        const res = await api<{ saved: number; rejected: { error: string }[] }>('/marks/sync', { body: { rows } });
        if (res.rejected.length) setMsg({ kind: 'error', text: `${res.rejected.length} mark(s) were not saved: ${res.rejected[0].error}` });
        else setMsg({ kind: 'ok', text: 'Marks saved.' });
        reload();
      }
    } catch (e) {
      if (isNetworkError(e)) await queue(); else setMsg({ kind: 'error', text: e instanceof ApiError ? e.message : 'Could not save' });
    } finally { setBusy(false); }
  };
  const addTest = async () => {
    setBusy(true); setMsg(null);
    try {
      await api(`/stream-subjects/${id}/assessments`, { body: { name: nt.name, kind: nt.kind, max_mark: Number(nt.max_mark), weight: Number(nt.weight), ...(termId ? { term_id: termId } : {}) } });
      setAdding(false); setNt({ ...nt, name: '' }); reload();
    } catch (e) { setMsg({ kind: 'error', text: isNetworkError(e) ? 'Adding a test needs a connection.' : e instanceof ApiError ? e.message : 'Could not add the test' }); } finally { setBusy(false); }
  };

  return (
    <div className="stack">
      <div className="card">
        <div className="row between">
          <div><h1 style={{ marginBottom: 2 }}>{ss.subject_name}</h1><div className="muted">{ss.class_name} {ss.stream_name} &middot; {labels.term} {data.term.number}, {data.term.year_name}</div></div>
          <Link className="btn secondary small" to="/marks">Back</Link>
        </div>
        <div className="form" style={{ marginTop: 10 }}>
          <Field label={labels.term}>
            <select value={termId || data.term.id} onChange={(e) => setTermId(e.target.value)}>
              {terms.data?.terms.map((t: any) => <option key={t.id} value={t.id}>{labels.term} {t.number}, {t.year_name}{t.is_current ? ' (current)' : ''}</option>) ?? <option>{labels.term} {data.term.number}</option>}
            </select>
          </Field>
        </div>
        {fromCache && <Banner kind="info">Offline: showing the marks saved on this phone.</Banner>}
        {!canEdit && <Banner kind="info">{data.locked_note ?? 'You can look at these marks but only the subject teacher or the head teacher can change them.'}</Banner>}
      </div>

      {data.assessments.length === 0 ? <div className="card"><Empty>No tests yet for this {labels.term.toLowerCase()}. {canEdit ? 'Add one below.' : ''}</Empty></div> : (
        <div className="card">
          <p className="muted small">Type each mark out of the maximum shown. Leave it empty if the pupil missed the test; it is then left out and does not count as zero.</p>
          <div className="table-wrap grid-wrap">
            <table className="mark-grid">
              <thead><tr>
                <th className="sticky-col">Pupil</th>
                {data.assessments.map((a: any) => <th key={a.id} className="num">{a.name}<div className="small muted">/{a.max_mark} &middot; w{a.weight}</div></th>)}
                <th className="num">{labels.term} %</th>
              </tr></thead>
              <tbody>
                {data.pupils.map((p: any) => {
                  const pct = livePercent(data.assessments.map((a: any) => { const v = vals[`${a.id}|${p.id}`] ?? ''; return { score: v === '' || isNaN(Number(v)) ? null : Number(v), max: a.max_mark, weight: a.weight }; }));
                  return (
                    <tr key={p.id}>
                      <td className="sticky-col"><div className="name">{p.name}</div><div className="small muted">{p.admission_no}</div></td>
                      {data.assessments.map((a: any) => {
                        const k = `${a.id}|${p.id}`, v = vals[k] ?? '';
                        return <td key={a.id} className="num"><input className={`mark-in ${bad(a, v) ? 'invalid' : ''} ${v !== orig[k] ? 'changed' : ''}`} inputMode="decimal" disabled={!canEdit}
                          aria-label={`${p.name}, ${a.name}, out of ${a.max_mark}`} value={v} onChange={(e) => setVals({ ...vals, [k]: numOnly(e.target.value) })} /></td>;
                      })}
                      <td className="num"><strong>{pct === null ? '-' : `${pct}%`}</strong>{p.grade && changedKeys.length === 0 ? <span className="muted"> {p.grade}</span> : null}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {anyBad && <Banner>A mark must be between 0 and the maximum for that test.</Banner>}
          {outbox.pending > 0 && <p className="small"><span className="badge warn">Saved on this phone, waiting to sync ({outbox.pending})</span> <button className="btn small secondary" onClick={() => syncOutbox()}>Sync now</button></p>}
          {canEdit && <div className="sticky-save"><Banner kind={msg?.kind}>{msg?.text}</Banner><button className="btn" disabled={busy || anyBad || changedKeys.length === 0} onClick={save}>{busy ? 'Saving...' : `Save marks${changedKeys.length ? ` (${changedKeys.length})` : ''}`}</button></div>}
        </div>
      )}
      {data.assessments.length === 0 && <Banner kind={msg?.kind}>{msg?.text}</Banner>}

      {canEdit && <div className="card">
        {!adding ? <button className="btn secondary" onClick={() => setAdding(true)}>Add a test or exam</button> : (
          <div className="form">
            <Field label="Name"><input value={nt.name} placeholder="Test 1" onChange={(e) => setNt({ ...nt, name: e.target.value })} /></Field>
            <Field label="Kind"><select value={nt.kind} onChange={(e) => setNt({ ...nt, kind: e.target.value })}><option value="test">Test</option><option value="exam">Exam</option></select></Field>
            <Field label="Out of (maximum mark)"><input inputMode="decimal" value={nt.max_mark} onChange={(e) => setNt({ ...nt, max_mark: numOnly(e.target.value) })} /></Field>
            <Field label="Weight (how much it counts)"><input inputMode="decimal" value={nt.weight} onChange={(e) => setNt({ ...nt, weight: numOnly(e.target.value) })} /></Field>
            <div className="row"><button className="btn" disabled={busy || !nt.name.trim() || !Number(nt.max_mark) || !Number(nt.weight)} onClick={addTest}>Add test</button><button className="btn secondary" onClick={() => setAdding(false)}>Cancel</button></div>
            <p className="muted small full">The {labels.term.toLowerCase()} result is the weighted percentage over the tests the pupil has a mark for. For example a test of weight 20 and an exam of weight 60: the exam counts three times as much.</p>
          </div>
        )}
      </div>}
    </div>
  );
}
