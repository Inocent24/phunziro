import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../auth';
import { Banner, Empty, LoadingTiles, useLoad } from '../ui';
import { fmtDate, methodLabel, mk } from '../format';

type Bar = { label: string; value: number; text: string; tone?: 'in' | 'warn' };

/** Horizontal bars as plain SVG: the label sits above its bar so it fits at 390px. Colours come from the tokens in styles.css. */
function HBars({ rows, max, label }: { rows: Bar[]; max: number; label: string }) {
  const W = 320, rowH = 30, bar = 9;
  return (
    <svg className="chart hbars" viewBox={`0 0 ${W} ${rows.length * rowH}`} role="img" aria-label={`${label}: ${rows.map((r) => `${r.label} ${r.text}`).join('; ')}`}>
      {rows.map((r, i) => {
        const y = i * rowH;
        const w = max > 0 ? Math.max(r.value > 0 ? 3 : 0, (r.value / max) * W) : 0;
        return (
          <g key={r.label}>
            <text className="chart-text" x={0} y={y + 11} fontSize="11.5">{r.label}</text>
            <text className="chart-text" x={W} y={y + 11} fontSize="11.5" textAnchor="end" fontWeight="600">{r.text}</text>
            <rect className="chart-track" x={0} y={y + 16} width={W} height={bar} rx={4} />
            <rect className={r.tone === 'warn' ? 'chart-bar-out' : 'chart-bar'} x={0} y={y + 16} width={w} height={bar} rx={4} />
          </g>);
      })}
    </svg>
  );
}

const pct = (n: number | null | undefined) => (n === null || n === undefined ? 'n/a' : `${n}%`);

export default function Dashboard() {
  const { user, term, labels } = useAuth();
  const isOwner = user!.role === 'owner';
  const [campus, setCampus] = useState('');
  const { data, error, loading } = useLoad(`/dashboard${campus ? `?campus_id=${campus}` : ''}`);
  const campuses = useLoad('/campuses');
  const d = data;
  const scopeName = campus ? campuses.data?.campuses.find((c: any) => c.id === campus)?.name : isOwner ? 'All campuses' : d?.campuses[0]?.name;
  return (
    <div className="stack">
      <div>
        <h1>Home</h1>
        {term ? <p className="muted" style={{ margin: 0 }}>{labels.term} {term.number}, {term.year_name} ({fmtDate(term.start_date)} to {fmtDate(term.end_date)}){scopeName ? ` · ${scopeName}` : ''}</p>
          : <Banner kind="info">No current {labels.term.toLowerCase()} is set. The owner can set one in Settings.</Banner>}
      </div>
      {isOwner && (campuses.data?.campuses.length ?? 0) > 1 && (
        <div className="row" role="group" aria-label="Campus">
          <button type="button" className={`chip ${campus === '' ? 'on' : ''}`} aria-pressed={campus === ''} onClick={() => setCampus('')}>All campuses</button>
          {campuses.data?.campuses.map((c: any) => <button key={c.id} type="button" className={`chip ${campus === c.id ? 'on' : ''}`} aria-pressed={campus === c.id} onClick={() => setCampus(c.id)}>{c.name}</button>)}
        </div>)}
      <Banner>{error}</Banner>
      {loading && !d ? <LoadingTiles n={4} /> : d && <>
        {d.alerts.length > 0 && (
          <section className="card alerts" aria-label="Alerts">
            <h2>Needs attention</h2>
            {d.alerts.map((a: any) => (
              <div className={`alert-row ${a.severity}`} key={a.kind}>
                <div className="alert-title">{a.title}</div>
                {a.items.length > 0 && <div className="muted small">{a.items.join(' · ')}{a.items.length >= 5 ? ' …' : ''}</div>}
                <Link className="small" to={a.link}>Open</Link>
              </div>))}
          </section>)}
        <div className="dash">
          {d.today_section && (
            <section className="card stack" aria-label="Today">
              <h2>Today</h2>
              <div className="grid">
                <div className="stat"><div className="label">Attendance</div><div className="value">{pct(d.today_section.attendance_percent)}</div></div>
                <div className="stat"><div className="label">Absent</div><div className="value owed">{d.today_section.absent}</div></div>
                <div className="stat"><div className="label">Registers not taken</div><div className={`value ${d.today_section.registers_missing.length ? 'owed' : 'paid'}`}>{d.today_section.registers_missing.length} <span className="muted small">of {d.today_section.streams_total}</span></div></div>
              </div>
              {!d.today_section.school_day && <p className="muted small">Today is a weekend.</p>}
              {d.today_section.registers_missing.length > 0 && <div><div className="muted small">No register yet</div>
                <div className="row" style={{ gap: 6 }}>{d.today_section.registers_missing.map((s: any) => <span className="badge warn" key={s.stream_id}>{s.name}{isOwner && !campus && d.campuses.length > 1 ? ` · ${s.campus_name}` : ''}</span>)}</div></div>}
              <Link className="small" to="/attendance?tab=absent">See who is absent</Link>
            </section>)}

          {d.fees_section && (
            <section className="card stack" aria-label="Fees this term">
              <h2>Fees this {labels.term.toLowerCase()}</h2>
              <div className="grid">
                <div className="stat"><div className="label">Billed</div><div className="value">{mk(d.fees_section.billed)}</div></div>
                <div className="stat"><div className="label">Collected</div><div className="value paid">{mk(d.fees_section.collected)}</div></div>
                <div className="stat"><div className="label">Owed (all terms)</div><div className="value owed">{mk(d.fees_section.owed)}</div></div>
                <div className="stat"><div className="label">Collected today</div><div className="value paid">{mk(d.fees_section.collected_today)}</div></div>
              </div>
              {d.fees_section.billed > 0 && <HBars label="Collected against billed" max={d.fees_section.billed} rows={[
                { label: 'Collected', value: d.fees_section.collected, text: `${Math.round((d.fees_section.collected / d.fees_section.billed) * 100)}% of billed` }]} />}
              {d.fees_section.by_method.length > 0 && <div><div className="muted small">Collected by method</div>
                <HBars label="Collected by method" max={Math.max(...d.fees_section.by_method.map((m: any) => m.total))}
                  rows={d.fees_section.by_method.map((m: any) => ({ label: methodLabel(m.method), value: m.total, text: mk(m.total) }))} /></div>}
              <Link className="small" to="/fees?tab=defaulters">Who owes</Link>
            </section>)}

          {d.results_section && (
            <section className="card stack" aria-label="Results">
              <h2>Results, {labels.term} {d.results_section.term.number}</h2>
              <p className="muted small" style={{ margin: 0 }}>Class mean by class</p>
              {d.results_section.streams.length === 0 ? <Empty>No marks yet.</Empty> : (
                <HBars label="Class means" max={100} rows={d.results_section.streams.map((s: any) => ({ label: `${s.name}${isOwner && !campus && d.campuses.length > 1 ? ` · ${s.campus_name}` : ''}`, value: s.mean, text: `${s.mean}%${s.change !== null ? ` (${s.change > 0 ? '+' : ''}${s.change})` : ''}`, tone: s.change !== null && s.change < 0 ? 'warn' : 'in' }))} />)}
              {d.results_section.biggest_drop && <p className="small"><strong>Biggest drop:</strong> {d.results_section.biggest_drop.name} fell {Math.abs(d.results_section.biggest_drop.change)} points since last {labels.term.toLowerCase()} (now {d.results_section.biggest_drop.mean}%).</p>}
              <Link className="small" to="/results">Open results</Link>
            </section>)}

          {isOwner && !campus && d.campuses.length > 1 && (
            <section className="card stack" aria-label="Campuses">
              <h2>Campuses</h2>
              {d.campuses.map((c: any) => (
                <button key={c.id} type="button" className="campus-row" onClick={() => setCampus(c.id)} aria-label={`Show ${c.name} only`}>
                  <div className="l1"><strong>{c.name}</strong><span className="muted small">{c.pupils} pupils</span></div>
                  <div className="campus-figs small">
                    {c.attendance && <span>Attendance {pct(c.attendance.percent)}{c.attendance.missing ? <span className="owed"> · {c.attendance.missing} not taken</span> : ''}</span>}
                    {c.fees && <span>Collected {mk(c.fees.collected)} of {mk(c.fees.billed)}</span>}
                    {c.fees && <span className="owed">Owed {mk(c.fees.owed)}</span>}
                    {c.results && c.results.mean !== null && <span>Mean {c.results.mean}%</span>}
                  </div>
                </button>))}
            </section>)}
        </div>
        <div className="row">
          <Link className="btn" to="/pupils">Find a pupil</Link>
          <Link className="btn secondary" to="/pupils/new">Add a pupil</Link>
          {d.modules.attendance && <Link className="btn secondary" to="/attendance">Registers</Link>}
          {d.modules.messages && <Link className="btn secondary" to="/messages">Messages</Link>}
        </div>
      </>}
    </div>
  );
}
