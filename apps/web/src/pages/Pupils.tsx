import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../auth';
import { Banner, Empty, Filters, Loading, useLoad } from '../ui';
import { fullName, mk, STATUS_LABEL } from '../format';

export default function Pupils() {
  const { user, canFees } = useAuth();
  const [q, setQ] = useState('');
  const [campus, setCampus] = useState('');
  const [cls, setCls] = useState('');
  const [stream, setStream] = useState('');
  const [status, setStatus] = useState('active');
  const [limit, setLimit] = useState(50);
  const campuses = useLoad('/campuses');
  const classes = useLoad('/classes');
  const streams = useLoad(`/streams${campus ? `?campus_id=${campus}` : ''}`);
  const qs = new URLSearchParams({ status, limit: String(limit) });
  if (q.trim()) qs.set('q', q.trim());
  if (campus) qs.set('campus_id', campus);
  if (cls) qs.set('class_id', cls);
  if (stream) qs.set('stream_id', stream);
  const list = useLoad(`/pupils?${qs}`);
  const isOwner = user!.role === 'owner';
  const canAdd = isOwner || user!.role === 'head';
  const streamOpts = (streams.data?.streams ?? []).filter((s: any) => !cls || s.class_id === cls);
  return (
    <div>
      <div className="row between" style={{ marginBottom: 12 }}><h1 style={{ margin: 0 }}>Pupils</h1>{canAdd && <Link className="btn" to="/pupils/new">Add pupil</Link>}</div>
      <Filters
        search={<label className="field"><span className="sr-only">Search by name or admission number</span><input type="search" aria-label="Search by name or admission number" value={q} onChange={(e) => { setQ(e.target.value); setLimit(50); }} placeholder="Search name or admission no." /></label>}
        chips={[
          ...(campus ? [{ label: campuses.data?.campuses.find((c: any) => c.id === campus)?.name ?? 'Campus', clear: () => { setCampus(''); setStream(''); } }] : []),
          ...(cls ? [{ label: classes.data?.classes.find((c: any) => c.id === cls)?.name ?? 'Class', clear: () => { setCls(''); setStream(''); } }] : []),
          ...(stream ? [{ label: (() => { const x = streamOpts.find((t: any) => t.id === stream); return x ? `${x.class_name} ${x.name}` : 'Stream'; })(), clear: () => setStream('') }] : []),
          ...(status !== 'active' ? [{ label: status === 'all' ? 'All statuses' : STATUS_LABEL[status], clear: () => setStatus('active') }] : []),
        ]}>
        {isOwner && <label className="field"><span>Campus</span><select value={campus} onChange={(e) => { setCampus(e.target.value); setStream(''); }}><option value="">All campuses</option>{campuses.data?.campuses.map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>}
        <label className="field"><span>Class</span><select value={cls} onChange={(e) => { setCls(e.target.value); setStream(''); }}><option value="">All classes</option>{classes.data?.classes.map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
        <label className="field"><span>Stream</span><select value={stream} onChange={(e) => setStream(e.target.value)}><option value="">All streams</option>{streamOpts.map((s: any) => <option key={s.id} value={s.id}>{s.class_name} {s.name}{isOwner ? ` (${s.campus_name})` : ''}</option>)}</select></label>
        <label className="field"><span>Status</span><select value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="active">Active</option><option value="left">Left</option><option value="transferred">Transferred</option><option value="graduated">Graduated</option><option value="all">All</option></select></label>
      </Filters>
      <Banner>{list.error}</Banner>
      {list.loading && !list.data ? <Loading /> : (
        <div className="card">
          {list.data?.pupils.length === 0 && <Empty>No pupils match.</Empty>}
          <ul className="list">
            {list.data?.pupils.map((p: any) => (
              <li key={p.id}><Link className="item" to={`/pupils/${p.id}`}>
                <div className="main">
                  <div className="name">{fullName(p)}</div>
                  <div className="muted small">No. {p.admission_no} &middot; {p.class_name} {p.stream_name}{isOwner ? ` · ${p.campus_name}` : ''}{p.status !== 'active' ? ` · ${STATUS_LABEL[p.status]}` : ''}</div>
                </div>
                {canFees && p.balance !== undefined && <span className={`badge ${p.balance > 0 ? 'owed' : 'paid'}`}>{p.balance > 0 ? <><span className="sr-only">Owes </span>{mk(p.balance)}</> : p.balance < 0 ? `Credit ${mk(-p.balance)}` : 'Paid up'}</span>}
              </Link></li>
            ))}
          </ul>
          {list.data && list.data.total > list.data.pupils.length && (
            <div className="row" style={{ justifyContent: 'center', marginTop: 10 }}>
              <span className="muted small">Showing {list.data.pupils.length} of {list.data.total}</span>
              <button className="btn secondary small" onClick={() => setLimit(limit + 50)}>Show more</button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
