import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, ApiError } from '../api';
import { useAuth } from '../auth';
import { Banner, Empty, Field, Loading, useCachedLoad, useLoad } from '../ui';
import { fmtDate } from '../format';

/** Split a subject name over at most two lines of about 16 characters, never cutting a word in half unless it has to. */
function wrapName(name: string, max = 16): string[] {
  if (name.length <= max) return [name];
  const words = name.split(' '); const lines = ['']; 
  for (const w of words) { const cur = lines[lines.length - 1]; if (!cur) lines[lines.length - 1] = w; else if ((cur + ' ' + w).length <= max) lines[lines.length - 1] = `${cur} ${w}`; else lines.push(w); }
  const cut = (t: string) => (t.length > max ? `${t.slice(0, max - 1)}…` : t);
  return lines.length > 2 ? [cut(lines[0]), cut(`${lines[1]} ${lines.slice(2).join(' ')}`)] : lines.map(cut);
}

/** Bars for the subject means. Plain SVG; colours come from the stylesheet. Text is 12px or more. */
export function MeansChart({ subjects, classMean }: { subjects: { name: string; mean: number | null }[]; classMean: number | null }) {
  const rows = subjects.filter((s) => s.mean !== null);
  const wrapped = rows.map((r) => wrapName(r.name));
  const rowH = 34, left = 104, right = 34, w = 330, top = 24, h = rows.length * rowH + top + 26;
  const x = (v: number) => left + ((w - left - right) * v) / 100;
  return (
    <svg viewBox={`0 0 ${w} ${h}`} role="img" aria-label={`Subject means, from ${rows.map((r) => `${r.name} ${r.mean}%`).join(', ')}${classMean !== null ? `. Class mean ${classMean}%` : ''}`} className="chart">
      {[0, 50, 100].map((t) => <g key={t}><line className="chart-grid" x1={x(t)} x2={x(t)} y1={top - 2} y2={h - 24} /><text className="chart-tick" x={x(t)} y={h - 8} fontSize={12} textAnchor="middle">{t}</text></g>)}
      {rows.map((s, i) => (
        <g key={s.name} transform={`translate(0 ${top + 2 + i * rowH})`}>
          <text className="chart-text" x={left - 6} y={wrapped[i].length > 1 ? 10 : 18} fontSize={12} textAnchor="end">{wrapped[i].map((ln, j) => <tspan key={j} x={left - 6} dy={j ? 13 : 0}>{ln}</tspan>)}</text>
          <rect className="chart-bar" x={left} y={5} width={Math.max(1, x(s.mean as number) - left)} height={20} rx={3} />
          <text className="chart-value" x={x(s.mean as number) + 4} y={20} fontSize={12} fontWeight={700} strokeWidth={3} paintOrder="stroke">{s.mean}</text>
        </g>
      ))}
      {classMean !== null && <g>
        <line className="chart-mean" x1={x(classMean)} x2={x(classMean)} y1={top - 8} y2={h - 24} strokeWidth={2} strokeDasharray="5 3" />
        <text className="chart-mean-label" x={x(classMean)} y={top - 11} fontSize={12} textAnchor="middle" fontWeight={700}>class {classMean}</text>
      </g>}
    </svg>
  );
}

const initials = (name: string | null) => (name ?? '').split(/\s+/).filter(Boolean).map((w) => w[0].toUpperCase()).join('');

const chg = (n: number | null) => (n === null ? '' : n > 0 ? `+${n}` : String(n));

export default function Results() {
  const { labels } = useAuth();
  const [sp, setSp] = useSearchParams();
  const classes = useCachedLoad('/my-classes');
  const terms = useLoad('/terms');
  const streams: any[] = classes.data?.streams ?? [];
  const streamId = sp.get('stream_id') ?? '';
  const termId = sp.get('term_id') ?? '';
  useEffect(() => { if (!streamId && streams.length) setSp({ stream_id: streams.find((s) => s.is_class_teacher)?.id ?? streams[0].id }, { replace: true }); }, [streams, streamId, setSp]);
  const set = (k: string, v: string) => { const n = new URLSearchParams(sp); if (v) n.set(k, v); else n.delete(k); setSp(n, { replace: true }); };
  const { data, error, loading, reload } = useCachedLoad(streamId ? `/results?stream_id=${streamId}${termId ? `&term_id=${termId}` : ''}` : null);

  return (
    <div className="stack">
      <h1 style={{ marginBottom: 0 }}>Results</h1>
      <div className="card form no-print">
        <Field label={labels.class}><select value={streamId} onChange={(e) => set('stream_id', e.target.value)}>
          {streams.map((s) => <option key={s.id} value={s.id}>{s.class_name} {s.name} ({s.campus_name})</option>)}</select></Field>
        <Field label={labels.term}><select value={termId || data?.term.id || ''} onChange={(e) => set('term_id', e.target.value)}>
          {terms.data?.terms.map((t: any) => <option key={t.id} value={t.id}>{labels.term} {t.number}, {t.year_name}{t.is_current ? ' (current)' : ''}</option>)}</select></Field>
      </div>
      {classes.loading || (loading && !data) ? <Loading rows={5} /> : null}
      <Banner>{error || classes.error}</Banner>
      {streams.length === 0 && !classes.loading && <Empty>No classes to show.</Empty>}
      {data && <Sheet data={data} reload={reload} labels={labels} />}
    </div>
  );
}

function Sheet({ data, reload, labels }: { data: any; reload: () => void; labels: { term: string; class: string } }) {
  // by position (1 first); pupils without a position go last, by name
  const pupils = [...data.pupils].sort((a: any, b: any) => Number(a.position === null) - Number(b.position === null) || (a.position ?? 0) - (b.position ?? 0) || a.name.localeCompare(b.name));
  const pointsOn = data.scheme?.ranking_method === 'best_six_points';
  const hasPrev = !!data.prev_term;
  const cardsUrl = `/report-cards?stream_id=${data.stream.id}&term_id=${data.term.id}`;
  return (
    <>
      <div className="card">
        <div className="row between">
          <div><h2 style={{ marginBottom: 2 }}>{data.stream.class_name} {data.stream.name}, {labels.term} {data.term.number}</h2>
            <div className="muted small">{data.term.year_name} &middot; {fmtDate(data.term.start_date)} to {fmtDate(data.term.end_date)}</div></div>
          <Link className="btn" to={cardsUrl}>Report cards</Link>
        </div>
        <div className="grid" style={{ marginTop: 10 }}>
          <div className="stat"><div className="label">Class mean</div><div className="value">{data.class_mean ?? '-'}{data.class_mean !== null ? '%' : ''}</div>
            {data.class_change !== null && <div className={`small ${data.class_change >= 0 ? 'paid' : 'owed'}`}>{chg(data.class_change)} since last {labels.term.toLowerCase()}</div>}</div>
          <div className="stat"><div className="label">Pupils with a position</div><div className="value">{data.ranked} of {data.pupils.length}</div></div>
        </div>
      </div>

      {data.subjects.length === 0 ? <div className="card"><Empty>No marks entered yet for this {labels.term.toLowerCase()}.</Empty></div> : <>
        <div className="card">
          <h2>Subject means</h2>
          <MeansChart subjects={data.subjects} classMean={data.class_mean} />
          <div className="table-wrap"><table>
            <thead><tr><th>Subject</th><th className="num">Mean</th>{hasPrev && <th className="num">Change</th>}<th>Teacher</th></tr></thead>
            <tbody>{data.subjects.map((s: any) => <tr key={s.id}><td>{s.name}</td><td className="num">{s.mean}%</td>{hasPrev && <td className={`num ${s.change === null ? '' : s.change >= 0 ? 'paid' : 'owed'}`}>{chg(s.change)}</td>}<td className="small muted"><span className="only-wide">{s.teacher_name ?? ''}</span><span className="only-narrow" title={s.teacher_name ?? ''}>{initials(s.teacher_name)}</span></td></tr>)}</tbody>
          </table></div>
        </div>

        <div className="card">
          <h2>Results sheet</h2>
          <p className="muted small">Each subject shows the percentage and grade. Pupils with the same result share a position (1, 2, 2, 4).</p>
          <div className="table-wrap grid-wrap"><table className="results-sheet">
            <thead><tr>
              <th className="sticky-pos num">Pos.</th><th className="sticky-col">Pupil</th>
              {data.subjects.map((s: any) => <th key={s.id} className="num" title={s.name}>{s.code ?? s.name.slice(0, 4)}</th>)}
              <th className="num">Average</th>{pointsOn && <th className="num">Points</th>}{hasPrev && <th className="num">Change</th>}
            </tr></thead>
            <tbody>
              {pupils.map((p: any) => (
                <tr key={p.id}>
                  <td className="sticky-pos num"><strong>{p.position ?? '-'}</strong></td>
                  <td className="sticky-col"><Link to={`/pupils/${p.id}`} className="name">{p.name}</Link></td>
                  {data.subjects.map((s: any) => { const r = p.subjects[s.id]; return <td key={s.id} className="num">{r ? <>{r.percent}<span className="muted"> {r.grade ?? ''}</span></> : '-'}</td>; })}
                  <td className="num"><strong>{p.held ? 'Held' : p.average ?? '-'}</strong></td>
                  {pointsOn && <td className="num"><strong>{p.points ?? '-'}</strong></td>}
                  {hasPrev && <td className={`num ${p.change === null ? '' : p.change >= 0 ? 'paid' : 'owed'}`}>{chg(p.change)}</td>}
                </tr>
              ))}
              <tr className="foot"><td className="sticky-pos" /><td className="sticky-col"><strong>Subject mean</strong></td>
                {data.subjects.map((s: any) => <td key={s.id} className="num"><strong>{s.mean}</strong></td>)}
                <td className="num"><strong>{data.class_mean ?? ''}</strong></td>{pointsOn && <td />}{hasPrev && <td className="num">{chg(data.class_change)}</td>}</tr>
            </tbody>
          </table></div>
          <p className="muted small">Ranked by <strong>{pointsOn ? `the best ${data.scheme.best_n} subjects' points (lower is better)` : 'average percent'}</strong>. Grading scheme: {data.scheme?.name ?? 'none chosen'}.</p>
          {pointsOn && <p className="muted small">Points: the best {data.scheme.best_n} subjects added up; a lower total is better. A pupil needs {data.scheme.best_n} subjects{data.scheme.compulsory_subject_id ? ' including the compulsory subject' : ''} to get a position.</p>}
        </div>

        <Comments data={data} reload={reload} />
      </>}
    </>
  );
}

function Comments({ data, reload }: { data: any; reload: () => void }) {
  const canCt = data.can_comment_class_teacher, canHead = data.can_comment_head;
  const [open, setOpen] = useState(false);
  if (!canCt && !canHead) return null;
  return (
    <div className="card">
      <div className="row between"><h2 style={{ marginBottom: 0 }}>Report card comments</h2><button className="btn secondary small" onClick={() => setOpen(!open)}>{open ? 'Hide' : 'Write comments'}</button></div>
      <p className="muted small">{canCt ? 'You write the class teacher\'s comment.' : ''} {canHead ? 'You write the head teacher\'s comment.' : ''}</p>
      {open && data.pupils.map((p: any) => <CommentRow key={p.id} p={p} termId={data.term.id} canCt={canCt} canHead={canHead} onSaved={reload} />)}
    </div>
  );
}
function CommentRow({ p, termId, canCt, canHead, onSaved }: { p: any; termId: string; canCt: boolean; canHead: boolean; onSaved: () => void }) {
  const [ct, setCt] = useState(p.class_teacher_comment ?? '');
  const [hd, setHd] = useState(p.head_comment ?? '');
  const [msg, setMsg] = useState('');
  const dirty = (canCt && ct !== (p.class_teacher_comment ?? '')) || (canHead && hd !== (p.head_comment ?? ''));
  const save = async () => {
    try {
      await api('/report-comments', { method: 'PUT', body: { pupil_id: p.id, term_id: termId, ...(canCt ? { class_teacher_comment: ct } : {}), ...(canHead ? { head_comment: hd } : {}) } });
      setMsg('Saved'); onSaved();
    } catch (e) { setMsg(e instanceof ApiError ? e.message : 'Could not save'); }
  };
  return (
    <div className="crow">
      <div className="l1"><span>{p.name}</span><span className="small muted">{msg}</span></div>
      {canCt && <Field label="Class teacher's comment"><textarea rows={2} maxLength={400} value={ct} onChange={(e) => { setCt(e.target.value); setMsg(''); }} /></Field>}
      {canHead && <Field label="Head teacher's comment"><textarea rows={2} maxLength={400} value={hd} onChange={(e) => { setHd(e.target.value); setMsg(''); }} /></Field>}
      <button className="btn secondary small" style={{ marginTop: 6 }} disabled={!dirty} onClick={save}>Save comment</button>
    </div>
  );
}
