import { Link, useSearchParams } from 'react-router-dom';
import { Banner, ErrorBack, Loading, useLoad } from '../ui';
import { fmtDate, mk } from '../format';

const pos = (n: number | null, of: number) => (n === null ? 'Not ranked' : `${n} out of ${of}`);

/** One page per pupil, A4. The browser's Print window can also "Save as PDF". */
export default function ReportCards() {
  const [sp] = useSearchParams();
  const q = sp.toString();
  const { data, error, loading } = useLoad(`/report-cards?${q}`);
  if (loading && !data) return <Loading />;
  if (error) return <ErrorBack error={error} to="/results" label="Back to results" />;
  const { template: tpl, school, term, stream, subjects, cards } = data;
  const c = tpl.config;
  const pupilId = sp.get('pupil_id');
  const back = pupilId ? `/pupils/${pupilId}` : `/results?stream_id=${stream.id}&term_id=${term.id}`;
  const showPoints = c.columns.points && !!data.scheme?.bands.some((b: any) => b.points !== null);
  const overrides = cards.filter((x: any) => x.override).length;
  return (
    <div>
      <div className="no-print stack" style={{ marginBottom: 14 }}>
        <div className="row">
          <button className="btn" onClick={() => window.print()}>Print {cards.length > 1 ? `all (${cards.length})` : 'this card'}</button>
          <Link className="btn secondary" to={back}>{pupilId ? 'Back to pupil' : 'Back to results'}</Link>
        </div>
        <p className="muted small">To get a PDF file, press Print and choose "Save as PDF" as the printer. Each pupil is on its own A4 page.</p>
        {overrides > 0 && <Banner kind="info">Override: {overrides} pupil{overrides === 1 ? ' has' : 's have'} fees outstanding and the school holds report cards until fees are cleared. You can see and print {overrides === 1 ? 'it' : 'them'} as head teacher or owner. This is recorded in the audit log.</Banner>}
      </div>
      {cards.length === 0 && <div className="empty">No pupils to show.</div>}
      {cards.map((p: any) => p.held ? (
        <div className="card no-print" key={p.pupil_id} style={{ marginBottom: 10 }}>
          <strong>{p.name}</strong> <span className="muted small">{p.admission_no}</span>
          <div className="banner info" style={{ marginTop: 8, marginBottom: 0 }}>Held: fees outstanding {mk(p.held_amount)}. The report card is shown again once the fees are cleared, or the head teacher can release it.</div>
        </div>
      ) : (
        <article className="report-card" key={p.pupil_id}>
          {p.override && <div className="no-print banner info">Override: fees outstanding {mk(p.held_amount)}. Shown to you as head teacher or owner.</div>}
          <header className="rc-head">
            {/^(\/(?![\/\\])|data:image\/)/.test(c.header.logo_url) && <img src={c.header.logo_url} alt="" className="rc-logo" />}
            <div>
              <h1>{c.header.school_name || school.name}</h1>
              {(c.header.motto || school.motto) && <div className="rc-motto">{c.header.motto || school.motto}</div>}
              {c.header.address && <div className="small">{c.header.address}</div>}
              <div className="rc-title">{c.header.title || 'Report card'}</div>
            </div>
          </header>
          <div className="rc-pupil">
            <div><span className="muted">Name</span> <strong>{p.name}</strong></div>
            <div><span className="muted">Admission no.</span> <strong>{p.admission_no}</strong></div>
            <div><span className="muted">{school.class_label}</span> <strong>{stream.class_name} {stream.name}</strong></div>
            <div><span className="muted">{school.term_label}</span> <strong>{term.number}, {term.year_name}</strong></div>
          </div>
          <table className="rc-table">
            <thead><tr>
              <th>Subject</th>
              {c.columns.marks && <th className="num">Marks %</th>}
              {c.columns.grade && <th className="num">Grade</th>}
              {showPoints && <th className="num">Points</th>}
              {c.columns.subject_position && <th className="num">Position</th>}
              {c.columns.teacher && <th className="rc-opt">Teacher</th>}
              {c.columns.remark && <th className="rc-opt">Remark</th>}
            </tr></thead>
            <tbody>
              {subjects.filter((s: any) => p.subjects[s.id]).map((s: any) => { const r = p.subjects[s.id]; return (
                <tr key={s.id}>
                  <td>{s.name}</td>
                  {c.columns.marks && <td className="num">{r.percent}</td>}
                  {c.columns.grade && <td className="num"><strong>{r.grade ?? ''}</strong></td>}
                  {showPoints && <td className="num">{r.points ?? ''}</td>}
                  {c.columns.subject_position && <td className="num">{r.position}</td>}
                  {c.columns.teacher && <td className="rc-opt">{s.teacher_initials}</td>}
                  {c.columns.remark && <td className="rc-opt">{r.remark ?? ''}</td>}
                </tr>); })}
            </tbody>
          </table>
          <div className="rc-overall">
            {c.overall.average && <div><span className="muted">Average</span> <strong>{p.average ?? '-'}%</strong></div>}
            {c.overall.points && data.scheme?.ranking_method === 'best_six_points' && <div><span className="muted">Points (best {data.scheme.best_n})</span> <strong>{p.points ?? '-'}</strong></div>}
            {c.overall.position && <div><span className="muted">Position</span> <strong>{pos(p.position, data.ranked)}</strong></div>}
            {c.overall.attendance && <div><span className="muted">Attendance</span> <strong>{p.attendance?.percent != null ? `${p.attendance.percent}%` : '-'}</strong></div>}
            {c.overall.change && p.change !== null && <div><span className="muted">Change since last {school.term_label.toLowerCase()}</span> <strong>{p.change > 0 ? '+' : ''}{p.change}</strong></div>}
          </div>
          {c.comments.class_teacher && <div className="rc-comment"><span className="muted">Class teacher's comment</span><div>{p.class_teacher_comment || ' '}</div></div>}
          {c.comments.head && <div className="rc-comment"><span className="muted">Head teacher's comment</span><div>{p.head_comment || ' '}</div></div>}
          <div className="rc-meta">
            {c.show_next_term && data.next_term_start && <div>Next {school.term_label.toLowerCase()} starts on <strong>{fmtDate(data.next_term_start)}</strong></div>}
            {c.show_fee_balance && p.fee_balance !== null && <div>Fee balance: <strong>{mk(Math.max(0, p.fee_balance))}</strong></div>}
          </div>
          <div className="rc-sign">{c.signatures.map((sg: string) => <div key={sg}><div className="line" />{sg}</div>)}</div>
          {c.footer && <div className="small muted rc-foot">{c.footer}</div>}
        </article>
      ))}
    </div>
  );
}
