import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, ApiError, isNetworkError, uuid } from '../api';
import { useAuth } from '../auth';
import { Banner, Empty, Field, Loading, Tabs, useCachedLoad, useTab } from '../ui';
import { fmtDate, todayLocal, plural } from '../format';
import { outboxAll, outboxPut, useOutbox, syncOutbox } from '../offline';

const CYCLE = ['present', 'absent', 'late', 'excused'] as const; // the order of the tally and of the More choices
type Status = (typeof CYCLE)[number];
const LABEL: Record<Status, string> = { present: 'Present', absent: 'Absent', late: 'Late', excused: 'Excused' };
const CLS: Record<Status, string> = { present: 'paid', absent: 'owed', late: 'warn', excused: '' };

type Tab = 'register' | 'absent' | 'pattern';

export default function Attendance() {
  const { labels } = useAuth();
  const [tab, setTab] = useTab<Tab>(['register', 'absent', 'pattern'], 'register');
  return (
    <div>
      <h1>Attendance</h1>
      <Tabs tabs={[['register', 'Take register'], ['absent', 'Absent today'], ['pattern', 'Low attendance']]} value={tab} onChange={setTab} />
      {tab === 'register' && <RegisterTab />}
      {tab === 'absent' && <AbsentTab />}
      {tab === 'pattern' && <PatternTab termLabel={labels.term} />}
    </div>
  );
}

function RegisterTab() {
  const { user, labels } = useAuth();
  const classes = useCachedLoad('/my-classes');
  const [streamId, setStreamId] = useState('');
  const [date, setDate] = useState(todayLocal());
  const streams: any[] = classes.data?.streams ?? [];
  useEffect(() => {
    if (!streamId && streams.length) setStreamId((streams.find((s) => s.is_class_teacher) ?? streams[0]).id);
  }, [streams, streamId]);
  if (classes.loading && !classes.data) return <Loading />;
  if (classes.error) return <Banner>{classes.error}</Banner>;
  if (!streams.length) return <Empty>{user!.role === 'teacher' ? `You have no ${plural(labels.class).toLowerCase()} yet. Ask the head teacher to assign you.` : `No ${plural(labels.class).toLowerCase()} set up yet.`}</Empty>;
  return (
    <div className="stack">
      <div className="card form">
        <Field label={labels.class}>
          <select value={streamId} onChange={(e) => setStreamId(e.target.value)}>
            {streams.map((s) => <option key={s.id} value={s.id}>{s.class_name} {s.name} ({s.campus_name}){s.is_class_teacher ? ' - yours' : ''}</option>)}
          </select>
        </Field>
        <Field label="Date"><input type="date" max={todayLocal()} value={date} onChange={(e) => e.target.value && setDate(e.target.value)} /></Field>
      </div>
      {streamId && <Register key={`${streamId}|${date}`} streamId={streamId} date={date} />}
    </div>
  );
}

function Register({ streamId, date }: { streamId: string; date: string }) {
  const path = `/attendance/register?stream_id=${streamId}&date=${date}`;
  const { data, error, loading, fromCache, reload } = useCachedLoad(path);
  const outbox = useOutbox();
  const [st, setSt] = useState<Record<string, Status>>({});
  const [dirty, setDirty] = useState(false);
  const [more, setMore] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'info' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!data) return;
    let live = true;
    (async () => {
      const init: Record<string, Status> = {};
      for (const p of data.pupils) init[p.id] = (p.status as Status) ?? 'present';
      // anything saved on this phone and not yet synced shows as the latest answer
      for (const o of await outboxAll('attendance')) if (o.row.date === date && init[o.row.pupil_id] !== undefined) init[o.row.pupil_id] = o.row.status;
      if (live) { setSt(init); setDirty(false); }
    })();
    return () => { live = false; };
  }, [data, date]);

  const counts = useMemo(() => {
    const c: Record<Status, number> = { present: 0, absent: 0, late: 0, excused: 0 };
    Object.values(st).forEach((s) => c[s]++);
    return c;
  }, [st]);
  if (loading && !data) return <Loading />;
  if (error) return <Banner>{error}</Banner>;
  const canEdit = data.can_edit;
  const put = (id: string, s: Status) => { if (!canEdit) return; setSt({ ...st, [id]: s }); setDirty(true); setMsg(null); };
  // one tap flips Present <-> Absent (almost every change); Late and Excused sit behind the "More" button on the row
  const toggle = (id: string) => put(id, (st[id] ?? 'present') === 'present' ? 'absent' : 'present');
  const allPresent = () => { if (!canEdit) return; const n: Record<string, Status> = {}; for (const p of data.pupils) n[p.id] = 'present'; setSt(n); setDirty(true); setMsg(null); setMore(null); };

  const save = async () => {
    setBusy(true); setMsg(null);
    const now = new Date().toISOString();
    const rows = data.pupils.map((p: any) => ({ client_uuid: uuid(), pupil_id: p.id, status: st[p.id], client_ts: now }));
    const queue = async () => {
      for (const r of rows) await outboxPut('attendance', `${r.pupil_id}|${date}`, { ...r, date });
      setDirty(false);
      setMsg({ kind: 'info', text: 'Saved on this phone, waiting to sync. It will be sent when you are back online.' });
    };
    try {
      if (!navigator.onLine) await queue();
      else {
        await api('/attendance', { body: { stream_id: streamId, date, rows } });
        setDirty(false); setMsg({ kind: 'ok', text: 'Register saved.' });
        reload();
      }
    } catch (e) {
      if (isNetworkError(e)) await queue();
      else setMsg({ kind: 'error', text: e instanceof ApiError ? e.message : 'Could not save' });
    } finally { setBusy(false); }
  };

  return (
    <div className="card">
      <div className="row between">
        <h2 style={{ marginBottom: 0 }}>{data.stream.class_name} {data.stream.name}</h2>
        <span className="muted small">{fmtDate(date)}{date === data.today ? ' (today)' : ''}</span>
      </div>
      {fromCache && <Banner kind="info">Offline: showing the register saved on this phone.</Banner>}
      {!canEdit && <Banner kind="info">{data.edit_note ?? 'This register cannot be changed.'}</Banner>}
      {canEdit && !data.taken && <p className="muted small">Everyone starts as Present. Tap a name to mark Absent, tap again to undo. Use More for Late or Excused.</p>}
      <div className="tally" role="status" aria-label="Register count">
        {CYCLE.map((s) => <span key={s} className={`badge ${CLS[s]}`}>{LABEL[s]} {counts[s]}</span>)}
        {canEdit && <button type="button" className="btn secondary small" onClick={allPresent}>All present</button>}
      </div>
      <ul className="list">
        {data.pupils.map((p: any) => {
          const cur: Status = st[p.id] ?? 'present', name = `${p.first_name} ${p.last_name}`;
          return (
            <li key={p.id}>
              <div className="reg-line">
                <button className="reg-row" onClick={() => toggle(p.id)} disabled={!canEdit} aria-label={`${name}: ${LABEL[cur]}. Tap to mark ${cur === 'present' ? 'absent' : 'present'}.`}>
                  <span className="main"><span className="name">{name}</span><span className="muted small"> {p.admission_no}</span></span>
                  <span className={`badge ${CLS[cur]}`}>{LABEL[cur]}</span>
                </button>
                {canEdit && <button type="button" className="btn secondary small more-btn" aria-expanded={more === p.id} aria-label={`${name}: more choices`} onClick={() => setMore(more === p.id ? null : p.id)}>More</button>}
              </div>
              {more === p.id && <div className="row reg-more" role="group" aria-label={`${name}: choose`}>
                {CYCLE.filter((x) => x !== cur).map((x) => <button key={x} type="button" className="btn secondary small" onClick={() => { put(p.id, x); setMore(null); }}>{LABEL[x]}</button>)}
              </div>}
            </li>
          );
        })}
      </ul>
      {data.pupils.length === 0 && <Empty>No active pupils in this class.</Empty>}
      {outbox.pending > 0 && <p className="small"><span className="badge warn">Saved on this phone, waiting to sync ({outbox.pending})</span> <button className="btn small secondary" onClick={() => syncOutbox()}>Sync now</button></p>}
      {canEdit && data.pupils.length > 0 && <div className="sticky-save"><Banner kind={msg?.kind}>{msg?.text}</Banner><button className="btn" disabled={busy || !dirty && data.taken} onClick={save}>{busy ? 'Saving…' : data.taken ? 'Save changes' : 'Save register'}</button>{!busy && data.taken && !dirty && !msg && <span className="muted small">No changes yet.</span>}</div>}
    </div>
  );
}

function AbsentTab() {
  const [date, setDate] = useState(todayLocal());
  const { data, error, loading } = useCachedLoad(`/attendance/absences?date=${date}`);
  return (
    <div className="stack">
      <div className="card form"><Field label="Date"><input type="date" max={todayLocal()} value={date} onChange={(e) => e.target.value && setDate(e.target.value)} /></Field></div>
      <Banner>{error}</Banner>
      {loading && !data ? <Loading /> : data && (
        <div className="card">
          <h2>{data.absent_total} absent on {fmtDate(date)}</h2>
          {data.not_taken > 0 && <p className="small"><span className="badge warn">{data.not_taken} register{data.not_taken === 1 ? '' : 's'} not taken yet</span></p>}
          {data.streams.length === 0 && <Empty>No classes to show.</Empty>}
          {data.streams.map((s: any) => (
            <div key={s.stream_id} className="crow">
              <div className="l1"><span>{s.class_name} {s.stream_name} <span className="muted small">{s.campus_name}</span></span>
                <span>{s.taken ? `${s.away.length} away of ${s.total}` : <span className="badge warn">Not taken</span>}</span></div>
              {s.away.map((a: any) => <div key={a.pupil_id} className="l2"><Link to={`/pupils/${a.pupil_id}`}>{a.name}</Link>: {LABEL[a.status as Status]}</div>)}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function PatternTab({ termLabel }: { termLabel: string }) {
  const [threshold, setThreshold] = useState('90');
  const t = Math.min(100, Math.max(1, Number(threshold) || 90));
  const { data, error, loading } = useCachedLoad(`/attendance/pattern?threshold=${t}`);
  return (
    <div className="stack">
      <div className="card form"><Field label="Show pupils below this attendance (%)"><input inputMode="numeric" value={threshold} onChange={(e) => setThreshold(e.target.value.replace(/\D/g, ''))} /></Field></div>
      <Banner>{error}</Banner>
      {loading && !data ? <Loading /> : data && (
        <div className="card">
          <h2>{data.pupils.length} pupil{data.pupils.length === 1 ? '' : 's'} below {data.threshold}% this {termLabel.toLowerCase()}</h2>
          <p className="muted small">Present and late count as attending. Absent and excused count as away. Only pupils with at least 5 recorded days are listed.</p>
          {data.pupils.length === 0 && <Empty>Nobody is below {data.threshold}%.</Empty>}
          {data.pupils.map((p: any) => (
            <div key={p.pupil_id} className="crow">
              <div className="l1"><Link to={`/pupils/${p.pupil_id}`}>{p.name}</Link><span className="owed">{p.percent}%</span></div>
              <div className="l2">{p.class_name} {p.stream_name} &middot; {p.absent} absent, {p.late} late, {p.excused} excused of {p.days} days</div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
