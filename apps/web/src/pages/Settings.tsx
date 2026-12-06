import { lazy, Suspense, useEffect, useState } from 'react';
import { api } from '../api';
import { useAuth } from '../auth';
import { Banner, Field, Loading, Tabs, useAction, useLoad, useTab } from '../ui';
import { fmtDate, plural } from '../format';
import { GradingTab, PromotionTab, SubjectsTab, TemplatesTab } from './SettingsMore';
import MessagesSettingsTab from './SettingsMessages';
const DownloadsPanel = lazy(() => import('./FeesMore').then((m) => ({ default: m.DownloadsPanel })));

type Tab = 'school' | 'modules' | 'campuses' | 'terms' | 'classes' | 'subjects' | 'grading' | 'cards' | 'promotion' | 'messages' | 'data';

export default function Settings() {
  const { user, labels, modules } = useAuth();
  const isOwner = user!.role === 'owner';
  const tabs: [Tab, string][] = isOwner
    ? [['school', 'School'], ['modules', 'Modules'], ['campuses', 'Campuses'], ['terms', `${plural(labels.term)}`], ['classes', `${plural(labels.class)} and streams`],
      ['subjects', 'Subjects and teachers'], ['grading', 'Grading'], ['cards', 'Report cards'], ['promotion', 'Year-end promotion'],
      ...(modules.messages ? [['messages', 'Messages'] as [Tab, string]] : []), ['data', 'Your data']]
    : [['classes', `${plural(labels.class)} and streams`], ['subjects', 'Subjects and teachers'], ['promotion', 'Year-end promotion'], ['data', 'Your data']];
  const [tab, setTab] = useTab<Tab>(tabs.map((t) => t[0]), tabs[0][0]);
  return (
    <div>
      <h1>Settings</h1>
      <Tabs tabs={tabs} value={tab} onChange={setTab} />
      {tab === 'school' && <SchoolTab />}
      {tab === 'modules' && <ModulesTab />}
      {tab === 'campuses' && <CampusesTab />}
      {tab === 'terms' && <TermsTab />}
      {tab === 'classes' && <ClassesTab isOwner={isOwner} />}
      {tab === 'subjects' && <SubjectsTab />}
      {tab === 'grading' && <GradingTab />}
      {tab === 'cards' && <TemplatesTab />}
      {tab === 'promotion' && <PromotionTab />}
      {tab === 'messages' && <MessagesSettingsTab />}
      {tab === 'data' && <Suspense fallback={<Loading />}><DownloadsPanel /></Suspense>}
    </div>
  );
}

function SchoolTab() {
  const { refresh } = useAuth();
  const { data } = useLoad('/school');
  const [f, setF] = useState({ name: '', motto: '', receipt_prefix: '', level: 'secondary', term_label: 'Term', class_label: 'Class', hold_reports_until_fees_cleared: false });
  const { busy, error, run } = useAction();
  const [ok, setOk] = useState('');
  useEffect(() => { if (data) setF({ name: data.school.name, motto: data.school.motto ?? '', receipt_prefix: data.school.receipt_prefix, level: data.school.level, term_label: data.school.term_label, class_label: data.school.class_label, hold_reports_until_fees_cleared: data.school.hold_reports_until_fees_cleared }); }, [data]);
  const save = () => run(async () => { await api('/school', { method: 'PATCH', body: f }); await refresh(); setOk('Saved.'); });
  if (!data) return <Loading />;
  return (
    <div className="card form">
      <Banner>{error}</Banner><Banner kind="ok">{ok}</Banner>
      <Field label="School name" className="full"><input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
      <Field label="Motto" className="full"><input value={f.motto} onChange={(e) => setF({ ...f, motto: e.target.value })} /></Field>
      <Field label="Receipt prefix (letters or numbers, up to 8)"><input value={f.receipt_prefix} onChange={(e) => setF({ ...f, receipt_prefix: e.target.value.toUpperCase() })} /></Field>
      <Field label="Level"><select value={f.level} onChange={(e) => setF({ ...f, level: e.target.value })}><option value="primary">Primary</option><option value="secondary">Secondary</option><option value="both">Primary and secondary</option></select></Field>
      <p className="muted small full">Receipt numbers look like {f.receipt_prefix || 'R'}-000123 and count up one by one for the whole school. A new prefix applies to new receipts only.</p>
      <Field label="Word for a school term (for example Term or Semester)"><input maxLength={20} value={f.term_label} onChange={(e) => setF({ ...f, term_label: e.target.value })} /></Field>
      <Field label="Word for a class (for example Class, Form or Year)"><input maxLength={20} value={f.class_label} onChange={(e) => setF({ ...f, class_label: e.target.value })} /></Field>
      <label className="check full"><input type="checkbox" checked={f.hold_reports_until_fees_cleared} onChange={(e) => setF({ ...f, hold_reports_until_fees_cleared: e.target.checked })} />
        <span><strong>Hold report cards until fees are cleared</strong><br /><span className="muted small">Off by default. When on, teachers see "held: fees outstanding" instead of the card; the head teacher and owner can still print it, and this is recorded.</span></span></label>
      <button className="btn" disabled={busy} onClick={save}>Save</button>
    </div>
  );
}

const MODULE_INFO: Record<string, [string, string]> = {
  fees: ['Fees', 'Fee structure, bills, payments, receipts and reports.'],
  attendance: ['Attendance', 'Daily registers for each class, absence lists and attendance patterns.'],
  marks: ['Marks and report cards', 'Mark entry, results sheets with positions, and printable report cards.'],
  messages: ['Messages to parents', 'WhatsApp and SMS: fee reminders, receipts, absence alerts, results and notices.'],
};
function ModulesTab() {
  const { refresh } = useAuth();
  const { data, reload } = useLoad('/modules');
  const { busy, error, run } = useAction();
  if (!data) return <Loading />;
  const set = (module: string, enabled: boolean) => run(async () => { await api(`/modules/${module}`, { method: 'PUT', body: { enabled } }); reload(); await refresh(); });
  return (
    <div className="card stack">
      <Banner>{error}</Banner>
      <p className="muted">Switch on only what the school uses. A switched-off module disappears from the menu and its screens stop working.</p>
      {data.modules.map((m: any) => (
        <label className="check" key={m.module}><input type="checkbox" checked={m.enabled} disabled={busy} onChange={(e) => set(m.module, e.target.checked)} />
          <span><strong>{MODULE_INFO[m.module][0]}</strong><br /><span className="muted small">{MODULE_INFO[m.module][1]}</span></span></label>
      ))}
    </div>
  );
}

function CampusesTab() {
  const { data, reload } = useLoad('/campuses');
  const { busy, error, run } = useAction();
  const [f, setF] = useState({ name: '', location: '' });
  const add = () => run(async () => { await api('/campuses', { body: f }); setF({ name: '', location: '' }); reload(); });
  const toggle = (c: any) => run(async () => { await api(`/campuses/${c.id}`, { method: 'PATCH', body: { is_active: !c.is_active } }); reload(); });
  return (
    <div className="stack">
      <Banner>{error}</Banner>
      <div className="card"><ul className="list">{data?.campuses.map((c: any) => (
        <li key={c.id}><div className="item"><div className="main"><div className="name">{c.name} {!c.is_active && <span className="badge warn">Closed</span>}</div><div className="muted small">{c.location}</div></div>
          <button className="btn secondary small" disabled={busy} onClick={() => toggle(c)}>{c.is_active ? 'Mark closed' : 'Reopen'}</button></div></li>))}</ul></div>
      <div className="card form">
        <Field label="New campus name"><input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Location"><input value={f.location} onChange={(e) => setF({ ...f, location: e.target.value })} /></Field>
        <button className="btn" disabled={busy || f.name.trim().length < 2} onClick={add}>Add campus</button>
      </div>
    </div>
  );
}

function TermsTab() {
  const { labels } = useAuth();
  const { data, reload } = useLoad('/terms');
  const { refresh } = useAuth();
  const { busy, error, run } = useAction();
  const year = new Date().getFullYear();
  const [y, setY] = useState({ name: `${year} school year`, start_date: `${year}-01-05`, end_date: `${year}-12-15` });
  const [ts, setTs] = useState([
    { number: 1, start_date: `${year}-01-05`, end_date: `${year}-04-30` },
    { number: 2, start_date: `${year}-05-15`, end_date: `${year}-08-15` },
    { number: 3, start_date: `${year}-09-01`, end_date: `${year}-12-15` },
  ]);
  const setCurrent = (id: string) => run(async () => { await api(`/terms/${id}/current`, { body: {} }); reload(); await refresh(); });
  const addYear = () => run(async () => { await api('/academic-years', { body: { ...y, terms: ts } }); reload(); await refresh(); });
  return (
    <div className="stack">
      <Banner>{error}</Banner>
      <div className="card">
        <h2>{plural(labels.term)}</h2>
        <p className="muted small">Exactly one term is current. Fees, bills and payments always belong to the current term.</p>
        <ul className="list">{data?.terms.map((t: any) => (
          <li key={t.id}><div className="item"><div className="main"><div className="name">Term {t.number}, {t.year_name} {t.is_current && <span className="badge paid">Current</span>}</div>
            <div className="muted small">{fmtDate(t.start_date)} to {fmtDate(t.end_date)}</div></div>
            {!t.is_current && <button className="btn secondary small" disabled={busy} onClick={() => confirm('Make this the current term?') && setCurrent(t.id)}>Make current</button>}</div></li>))}</ul>
      </div>
      <div className="card stack">
        <h2>Add an academic year</h2>
        <div className="form">
          <Field label="Name"><input value={y.name} onChange={(e) => setY({ ...y, name: e.target.value })} /></Field>
          <Field label="Starts"><input type="date" value={y.start_date} onChange={(e) => setY({ ...y, start_date: e.target.value })} /></Field>
          <Field label="Ends"><input type="date" value={y.end_date} onChange={(e) => setY({ ...y, end_date: e.target.value })} /></Field>
        </div>
        {ts.map((t, i) => (
          <div className="form" key={t.number}>
            <div><strong>Term {t.number}</strong></div>
            <Field label="Starts"><input type="date" value={t.start_date} onChange={(e) => setTs(ts.map((x, j) => (j === i ? { ...x, start_date: e.target.value } : x)))} /></Field>
            <Field label="Ends"><input type="date" value={t.end_date} onChange={(e) => setTs(ts.map((x, j) => (j === i ? { ...x, end_date: e.target.value } : x)))} /></Field>
          </div>
        ))}
        <button className="btn" disabled={busy} onClick={addYear}>Add year and terms</button>
      </div>
    </div>
  );
}

function ClassesTab({ isOwner }: { isOwner: boolean }) {
  const classes = useLoad('/classes');
  const streams = useLoad('/streams');
  const campuses = useLoad('/campuses');
  const { busy, error, run } = useAction();
  const [c, setC] = useState({ name: '', level: 'secondary' });
  const [s, setS] = useState({ campus_id: '', class_id: '', name: '' });
  const addClass = () => run(async () => { await api('/classes', { body: { ...c, sort_order: (classes.data?.classes.length ?? 0) + 1 } }); setC({ ...c, name: '' }); classes.reload(); });
  const addStream = () => run(async () => { await api('/streams', { body: s }); setS({ ...s, name: '' }); streams.reload(); });
  return (
    <div className="stack">
      <Banner>{error}</Banner>
      <div className="card">
        <h2>Classes and streams</h2>
        {classes.data?.classes.map((cl: any) => (
          <div key={cl.id} style={{ marginBottom: 8 }}><strong>{cl.name}</strong>
            <div className="row">{streams.data?.streams.filter((x: any) => x.class_id === cl.id).map((x: any) => <span key={x.id} className="badge">{x.name} ({x.campus_name}, {x.active_pupils} pupils)</span>)}</div></div>
        ))}
      </div>
      <div className="card form">
        <Field label="Campus"><select value={s.campus_id} onChange={(e) => setS({ ...s, campus_id: e.target.value })}><option value="">Choose…</option>{campuses.data?.campuses.map((x: any) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></Field>
        <Field label="Class"><select value={s.class_id} onChange={(e) => setS({ ...s, class_id: e.target.value })}><option value="">Choose…</option>{classes.data?.classes.map((x: any) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></Field>
        <Field label="New stream name"><input value={s.name} placeholder="A" onChange={(e) => setS({ ...s, name: e.target.value })} /></Field>
        <button className="btn" disabled={busy || !s.campus_id || !s.class_id || !s.name.trim()} onClick={addStream}>Add stream</button>
      </div>
      {isOwner && <div className="card form">
        <Field label="New class name"><input value={c.name} placeholder="Form 5, Standard 1…" onChange={(e) => setC({ ...c, name: e.target.value })} /></Field>
        <Field label="Level"><select value={c.level} onChange={(e) => setC({ ...c, level: e.target.value })}><option value="primary">Primary</option><option value="secondary">Secondary</option></select></Field>
        <button className="btn" disabled={busy || !c.name.trim()} onClick={addClass}>Add class</button>
      </div>}
    </div>
  );
}
