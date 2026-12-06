import { Link, useParams } from 'react-router-dom';
import { Banner, ErrorBack, Loading, useLoad } from '../ui';
import { fmtDate, fullName, mk, STATUS_LABEL } from '../format';

const Header = ({ school, title }: { school: any; title: string }) => (
  <header className="rc-head"><div><h1>{school.name}</h1>{school.motto && <div className="rc-motto">{school.motto}</div>}<div className="rc-title">{title}</div></div></header>
);

export function TransferLetter() {
  const { id } = useParams();
  const { data, error, loading } = useLoad(`/pupils/${id}/transfer-letter`);
  if (loading && !data) return <Loading />;
  if (error) return <ErrorBack error={error} to={`/pupils/${id}`} label="Back to pupil" />;
  const { school, pupil: p, latest_results: r } = data;
  return (
    <div>
      <div className="row no-print" style={{ marginBottom: 12 }}><button className="btn" onClick={() => window.print()}>Print letter</button><Link className="btn secondary" to={`/pupils/${id}`}>Back to pupil</Link></div>
      <p className="muted small no-print">To get a PDF file, press Print and choose "Save as PDF".</p>
      <article className="report-card letter">
        <Header school={school} title="Transfer letter" />
        <p>To whom it may concern,</p>
        <p>This is to confirm that <strong>{fullName(p)}</strong> (admission number <strong>{p.admission_no}</strong>) was a pupil of {school.name}.</p>
        <table className="rc-table"><tbody>
          <tr><th>Status</th><td>{STATUS_LABEL[p.status]}</td></tr>
          <tr><th>Admitted on</th><td>{fmtDate(p.admitted_on)}</td></tr>
          <tr><th>{p.status === 'transferred' ? 'Transferred on' : 'Left on'}</th><td>{fmtDate(p.left_on)}</td></tr>
          <tr><th>Last {school.class_label.toLowerCase()}</th><td>{p.class_name} {p.stream_name}, {p.campus_name}</td></tr>
          <tr><th>Date of birth</th><td>{p.date_of_birth ? fmtDate(p.date_of_birth) : 'Not recorded'}</td></tr>
          <tr><th>Attendance</th><td>{data.attendance_percent !== null ? `${data.attendance_percent}% over ${data.attendance_days} recorded days` : 'No register records'}</td></tr>
          <tr><th>Fees</th><td>{data.fee_balance > 0 ? `Balance owing: ${mk(data.fee_balance)}` : data.fee_balance < 0 ? `Cleared (credit ${mk(-data.fee_balance)})` : 'Cleared. No balance owing.'}</td></tr>
        </tbody></table>
        {r ? <>
          <h3 style={{ marginTop: 14 }}>Latest results: {school.term_label} {r.term.number}, {r.term.year_name} ({r.class_name} {r.stream_name})</h3>
          <p>Average {r.average}%{r.position ? `, position ${r.position} out of ${r.ranked}` : ''}.</p>
          <table className="rc-table"><thead><tr><th>Subject</th><th className="num">Marks %</th><th className="num">Grade</th></tr></thead>
            <tbody>{r.subjects.map((s: any) => <tr key={s.name}><td>{s.name}</td><td className="num">{s.percent}</td><td className="num">{s.grade}</td></tr>)}</tbody></table>
        </> : <p>No results are recorded.</p>}
        <p style={{ marginTop: 18 }}>We wish {p.sex === 'female' ? 'her' : 'him'} well.</p>
        <div className="rc-sign"><div><div className="line" />Head teacher</div><div><div className="line" />School stamp</div><div><div className="line" />Date</div></div>
      </article>
    </div>
  );
}

export function FullHistory() {
  const { id } = useParams();
  const { data, error, loading } = useLoad(`/pupils/${id}/history`);
  if (loading && !data) return <Loading />;
  if (error) return <ErrorBack error={error} to={`/pupils/${id}`} label="Back to pupil" />;
  const { school, pupil: p, terms } = data;
  return (
    <div>
      <div className="row no-print" style={{ marginBottom: 12 }}><button className="btn" onClick={() => window.print()}>Print history</button><Link className="btn secondary" to={`/pupils/${id}`}>Back to pupil</Link></div>
      <article className="report-card letter">
        <Header school={school} title="Pupil history" />
        <div className="rc-pupil"><div><span className="muted">Name</span> <strong>{fullName(p)}</strong></div><div><span className="muted">Admission no.</span> <strong>{p.admission_no}</strong></div>
          <div><span className="muted">Admitted</span> <strong>{fmtDate(p.admitted_on)}</strong></div><div><span className="muted">Status</span> <strong>{STATUS_LABEL[p.status]}{p.left_on ? ` (${fmtDate(p.left_on)})` : ''}</strong></div></div>
        <table className="rc-table">
          <thead><tr><th>{school.term_label}</th><th>{school.class_label}</th><th className="num">Average</th><th className="num">Position</th><th className="num">Attendance</th><th className="num">Billed</th><th className="num">Paid</th></tr></thead>
          <tbody>{terms.map((t: any) => (
            <tr key={t.term.id}><td>{t.term.number}, {t.term.year_name}</td><td>{t.class_name} {t.stream_name}</td>
              <td className="num">{t.average !== null ? `${t.average}%` : '-'}</td><td className="num">{t.position ? `${t.position} of ${t.ranked}` : '-'}</td>
              <td className="num">{t.attendance_percent !== null ? `${t.attendance_percent}%` : '-'}</td><td className="num">{mk(t.billed)}</td><td className="num">{mk(t.paid)}</td></tr>))}</tbody>
        </table>
        {terms.length === 0 && <p className="muted">Nothing recorded yet.</p>}
        <p className="muted small">Billed excludes arrears carried from earlier terms, so nothing is counted twice.</p>
      </article>
    </div>
  );
}
