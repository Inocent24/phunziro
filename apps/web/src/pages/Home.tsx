import { Link } from 'react-router-dom';
import { useAuth } from '../auth';
import { Banner, LoadingTiles, useLoad } from '../ui';
import { fmtDate, mk } from '../format';
import Dashboard from './Dashboard';

export default function Home() {
  const { user } = useAuth();
  return user!.role === 'owner' || user!.role === 'head' ? <Dashboard /> : <SimpleHome />;
}

/** Bursar and teacher Home, unchanged from before: fees figures for the bursar, shortcuts for both. */
function SimpleHome() {
  const { user, term, canFees, labels, modules } = useAuth();
  const { data, error, loading } = useLoad('/home');
  const canWrite = user!.role === 'owner' || user!.role === 'head';
  return (
    <div>
      <h1>Home</h1>
      {term ? <p className="muted">Current {labels.term.toLowerCase()}: {labels.term} {term.number}, {term.year_name} ({fmtDate(term.start_date)} to {fmtDate(term.end_date)})</p>
        : <Banner kind="info">No current {labels.term.toLowerCase()} is set. The owner can set one in Settings.</Banner>}
      <Banner>{error}</Banner>
      {loading && !data ? <LoadingTiles n={user!.role === 'bursar' ? 3 : 4} /> : data && (
        <div className="grid">
          <div className="stat"><div className="label">Pupils</div><div className="value">{data.pupils}</div></div>
          {data.fees && <>
            <div className="stat"><div className="label">Collected today</div><div className="value paid">{mk(data.fees.collected_today)}</div></div>
            <div className="stat"><div className="label">Collected this term</div><div className="value paid">{mk(data.fees.collected_term)}</div></div>
            <div className="stat"><div className="label">Owed</div><div className="value owed">{mk(data.fees.owed)}</div></div>
          </>}
        </div>
      )}
      <div className="row" style={{ marginTop: 16 }}>
        <Link className="btn" to="/pupils">Find a pupil</Link>
        {canWrite && <Link className="btn secondary" to="/pupils/new">Add a pupil</Link>}
        {canFees && <Link className="btn secondary" to="/fees">Fees</Link>}
        {modules.attendance && <Link className="btn secondary" to="/attendance">Take the register</Link>}
        {modules.marks && <Link className="btn secondary" to="/marks">Enter marks</Link>}
      </div>
    </div>
  );
}
