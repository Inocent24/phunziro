import { Link, useParams } from 'react-router-dom';
import { ErrorBack, Loading, useLoad } from '../ui';
import { fmtDate, fullName, methodLabel, mk } from '../format';

export default function Receipt() {
  const { id } = useParams();
  const { data, error, loading } = useLoad(`/payments/${id}`);
  if (loading && !data) return <Loading />;
  if (error) return <ErrorBack error={error} to="/fees" label="Back to fees" />;
  const { payment: p, pupil, school, payment_reference, balance_now } = data;
  return (
    <div>
      <div className="row no-print" style={{ marginBottom: 12 }}>
        <button className="btn" onClick={() => window.print()}>Print receipt</button>
        <Link className="btn secondary" to={`/pupils/${pupil.id}`}>Back to pupil</Link>
      </div>
      <div className="receipt">
        <h1>{school.name}</h1>
        {school.motto && <div className="motto">{school.motto}</div>}
        <div className="line"><span>Receipt no.</span><strong>{p.receipt_no}</strong></div>
        <div className="line"><span>Date paid</span><span>{fmtDate(p.paid_on)}</span></div>
        <div className="line"><span>Pupil</span><strong>{fullName(pupil)}</strong></div>
        <div className="line"><span>Admission no. (payment reference)</span><strong>{payment_reference}</strong></div>
        <div className="line"><span>Class</span><span>{pupil.class_name} {pupil.stream_name}, {pupil.campus_name}</span></div>
        {p.voided_at && <div className="void-mark">VOIDED: {p.void_reason}</div>}
        <div className={`amount ${p.voided_at ? 'voided' : ''}`}>{mk(p.amount)}</div>
        <div className="line"><span>Paid by</span><span>{methodLabel(p.method)}</span></div>
        {p.reference && <div className="line"><span>Reference</span><span>{p.reference}</span></div>}
        <div className="line"><span>Received by</span><span>{p.recorded_by_name}</span></div>
        <div className="line"><span>{balance_now < 0 ? 'Credit on account' : 'Balance owing'} (now)</span><strong>{mk(Math.abs(balance_now))}</strong></div>
        <p className="muted small" style={{ marginTop: 10 }}>Parents can pay on Airtel Money or TNM Mpamba using <strong>{payment_reference}</strong> as the reference. Thank you.</p>
      </div>
    </div>
  );
}
