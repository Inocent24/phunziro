import { lazy, Suspense, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { useAuth } from '../auth';
import { Banner, Empty, Field, Filters, Loading, Tabs, useAction, useLoad, useTab } from '../ui';
import { fmtDate, fmtShort, fullName, methodLabel, mk } from '../format';
import PayForm from './PayForm';
import { useConnection } from '../offline';

type Tab = 'payments' | 'structure' | 'bill' | 'defaulters' | 'collections' | 'expenses' | 'cashflow' | 'import' | 'instalments' | 'downloads';
const FinanceMore = {
  Expenses: lazy(() => import('./FeesMore').then((m) => ({ default: m.ExpensesTab }))),
  CashFlow: lazy(() => import('./FeesMore').then((m) => ({ default: m.CashFlowTab }))),
  Import: lazy(() => import('./FeesMore').then((m) => ({ default: m.ImportTab }))),
  Instalments: lazy(() => import('./FeesMore').then((m) => ({ default: m.InstalmentsTab }))),
  Downloads: lazy(() => import('./FeesMore').then((m) => ({ default: m.DownloadsTab }))),
};

export default function Fees() {
  const { term } = useAuth();
  const [tab, setTab] = useTab<Tab>(['payments', 'structure', 'bill', 'defaulters', 'collections', 'expenses', 'cashflow', 'import', 'instalments', 'downloads'], 'payments');
  return (
    <div>
      <h1>Fees</h1>
      {!term && <Banner kind="info">No current term is set. Ask the owner to set one in Settings before billing or taking payments.</Banner>}
      <Tabs value={tab} onChange={setTab} tabs={[['payments', 'Payments'], ['structure', 'Fee structure'], ['bill', 'Bill the term'], ['defaulters', 'Who owes'], ['collections', 'Collections'],
        ['expenses', 'Expenses'], ['cashflow', 'Cash flow'], ['import', 'Import statement'], ['instalments', 'Instalments'], ['downloads', 'Downloads']]} />
      {tab === 'payments' && <PaymentsTab />}
      {tab === 'structure' && <StructureTab />}
      {tab === 'bill' && <BillTab />}
      {tab === 'defaulters' && <DefaultersTab />}
      {tab === 'collections' && <CollectionsTab />}
      <Suspense fallback={<Loading />}>
        {tab === 'expenses' && <FinanceMore.Expenses />}
        {tab === 'cashflow' && <FinanceMore.CashFlow />}
        {tab === 'import' && <FinanceMore.Import />}
        {tab === 'instalments' && <FinanceMore.Instalments />}
        {tab === 'downloads' && <FinanceMore.Downloads />}
      </Suspense>
    </div>
  );
}

function PaymentsTab() {
  const [q, setQ] = useState('');
  const [pick, setPick] = useState<any>(null);
  const search = useLoad(q.trim().length >= 2 ? `/pupils?q=${encodeURIComponent(q.trim())}&limit=8` : null, [q]);
  const [limit, setLimit] = useState(20);
  const recent = useLoad(`/payments?limit=${limit}`);
  return (
    <div className="stack">
      <div className="card stack">
        <h2>Record a payment</h2>
        {pick ? <>
          <div className="row between"><div><strong>{fullName(pick)}</strong><div className="muted small">No. {pick.admission_no} | {pick.class_name} {pick.stream_name}</div></div>
            <button className="btn secondary small" onClick={() => setPick(null)}>Change pupil</button></div>
          <PayForm pupilId={pick.id} reference={pick.admission_no} onDone={recent.reload} />
        </> : <>
          <Field label="Find the pupil by name or admission number"><input type="search" value={q} onChange={(e) => setQ(e.target.value)} /></Field>
          <ul className="list">{search.data?.pupils.map((p: any) => <li key={p.id}><a href="#pick" className="item" onClick={(e) => { e.preventDefault(); setPick(p); }}>
            <div className="main"><div className="name">{fullName(p)}</div><div className="muted small">No. {p.admission_no} &middot; {p.class_name} {p.stream_name}</div></div>
            {p.balance > 0 && <span className="badge owed">Owes {mk(p.balance)}</span>}</a></li>)}</ul>
        </>}
      </div>
      <div className="card">
        <h2>Latest payments</h2>
        {recent.loading && !recent.data ? <Loading /> : recent.data?.payments.length === 0 ? <Empty>No payments yet.</Empty> : <>
          <div className="table-wrap only-wide"><table><thead><tr><th>Date</th><th>Pupil</th><th>Method</th><th className="num">Amount</th><th /></tr></thead><tbody>
            {recent.data?.payments.map((p: any) => (
              <tr key={p.id} className={p.voided_at ? 'voided' : ''}><td>{fmtDate(p.paid_on)}</td><td><Link to={`/pupils/${p.pupil_id}`}>{fullName(p)}</Link></td><td>{methodLabel(p.method)}</td><td className="num">{mk(p.amount)}</td><td><Link className="hit" to={`/receipts/${p.id}`}>{p.receipt_no}</Link></td></tr>
            ))}</tbody></table></div>
          <div className="only-narrow">
            {recent.data?.payments.map((p: any) => (
              <div className={`crow ${p.voided_at ? 'voided' : ''}`} key={p.id}>
                <div className="l1"><Link to={`/pupils/${p.pupil_id}`}>{fullName(p)}</Link><span>{mk(p.amount)}</span></div>
                <div className="l2">{fmtShort(p.paid_on)} &middot; {methodLabel(p.method)} &middot; <Link className="hit" to={`/receipts/${p.id}`}>{p.receipt_no}</Link></div>
              </div>
            ))}</div>
          {recent.data?.payments.length === limit && <div className="row" style={{ justifyContent: 'center', marginTop: 10 }}>
            <button className="btn secondary small" onClick={() => setLimit(limit + 20)}>Show more</button></div>}
        </>}
      </div>
    </div>
  );
}

function StructureTab() {
  const { user } = useAuth();
  const isOwner = user!.role === 'owner';
  const classes = useLoad('/classes');
  const campuses = useLoad('/campuses');
  const items = useLoad('/fee-items');
  const editable = (i: any) => isOwner || i.campus_id === user!.campus_id;
  const { busy, error, run, setError } = useAction();
  const [form, setForm] = useState({ class_id: '', campus_id: '', name: '', amount: '', optional: false });
  const [edit, setEdit] = useState<any>(null);
  const add = () => run(async () => {
    await api('/fee-items', { body: { class_id: form.class_id, campus_id: isOwner ? (form.campus_id || null) : user!.campus_id, name: form.name, amount: Number(form.amount.replace(/,/g, '')), optional: form.optional } });
    setForm({ ...form, name: '', amount: '', optional: false }); items.reload();
  });
  const save = () => run(async () => { await api(`/fee-items/${edit!.id}`, { method: 'PATCH', body: { name: edit!.name, amount: Number(edit!.amount.replace(/,/g, '')), optional: edit!.optional } }); setEdit(null); items.reload(); });
  const del = (id: string) => confirm('Remove this fee item? Bills already made are not changed.') && run(async () => { await api(`/fee-items/${id}`, { method: 'DELETE' }); items.reload(); });
  return (
    <div className="stack">
      <Banner>{error || items.error}</Banner>
      <p className="muted">Fees for the current term. Items marked optional (boarding, transport) are only billed to pupils who take them.</p>
      {classes.data?.classes.map((c: any) => {
        const rows = (items.data?.fee_items ?? []).filter((i: any) => i.class_id === c.id);
        const must = rows.filter((i: any) => !i.optional), opt = rows.filter((i: any) => i.optional);
        // items for one campus add to the ones for all campuses, so each campus has its own total
        const base = must.filter((i: any) => !i.campus_id).reduce((n: number, i: any) => n + i.amount, 0);
        const perCampus = [...new Map(must.filter((i: any) => i.campus_id).map((i: any) => [i.campus_id, i.campus_name])).entries()] as [string, string][];
        const totals: { label: string; amount: number }[] = perCampus.length === 0 ? [{ label: 'Compulsory total', amount: base }]
          : [...(base ? [{ label: 'Compulsory total, all campuses', amount: base }] : []), ...perCampus.map(([cid, cname]) => ({ label: `Compulsory total, ${cname}`, amount: base + must.filter((i: any) => i.campus_id === cid).reduce((n: number, i: any) => n + i.amount, 0) }))];
        const line = (i: any) => edit?.id === i.id ? (
          <tr key={i.id}><td colSpan={3}><div className="form">
            <Field label="Name"><input value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></Field>
            <Field label="Amount (MK)"><input inputMode="numeric" value={edit.amount} onChange={(e) => setEdit({ ...edit, amount: e.target.value })} /></Field>
            <label className="check"><input type="checkbox" checked={edit.optional} onChange={(e) => setEdit({ ...edit, optional: e.target.checked })} />Optional</label>
            <div className="row"><button className="btn small" disabled={busy} onClick={save}>Save</button><button className="btn secondary small" onClick={() => { setEdit(null); setError(''); }}>Cancel</button></div></div></td></tr>
        ) : (
          <tr key={i.id}><td>{i.name}{i.optional && <> <span className="badge warn">Optional</span></>}<div className="muted small">{i.campus_name ? `${i.campus_name} only` : 'All campuses'}</div></td><td className="num">{mk(i.amount)}</td>
            <td className="num">{editable(i) ? <div className="row row-actions" style={{ justifyContent: 'flex-end' }}><button className="btn secondary small" onClick={() => setEdit({ id: i.id, name: i.name, amount: String(i.amount), optional: i.optional })}>Edit</button><button className="btn small danger-text" disabled={busy} onClick={() => del(i.id)}>Remove</button></div> : <span className="muted small">Owner only</span>}</td></tr>
        );
        return (
          <div className="card" key={c.id}>
            <h2>{c.name}</h2>
            {rows.length === 0 && <p className="muted small">No fees set.</p>}
            {rows.length > 0 && <table><tbody>
              {must.map(line)}
              {totals.map((t) => <tr className="total" key={t.label}><th>{t.label}</th><th className="num">{mk(t.amount)}</th><th /></tr>)}
              {opt.length > 0 && <tr><th colSpan={3}>Optional items (billed only to pupils who take them)</th></tr>}
              {opt.map(line)}
            </tbody></table>}
          </div>
        );
      })}
      <div className="card">
        <h2>Add a fee item</h2>
        <div className="form">
          <Field label="Class"><select value={form.class_id} onChange={(e) => setForm({ ...form, class_id: e.target.value })}><option value="">Choose…</option>{classes.data?.classes.map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
          <Field label="Campus">{isOwner
            ? <select value={form.campus_id} onChange={(e) => setForm({ ...form, campus_id: e.target.value })}><option value="">All campuses</option>{campuses.data?.campuses.map((c: any) => <option key={c.id} value={c.id}>{c.name} only</option>)}</select>
            : <select value={user!.campus_id ?? ''} disabled>{campuses.data?.campuses.map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>}</Field>
          <Field label="Name"><input value={form.name} placeholder="Tuition, Boarding…" onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
          <Field label="Amount (MK)"><input inputMode="numeric" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} /></Field>
          <label className="check"><input type="checkbox" checked={form.optional} onChange={(e) => setForm({ ...form, optional: e.target.checked })} />Optional item</label>
          <button className="btn" disabled={busy || !form.class_id || !form.name || !form.amount} onClick={add}>Add item</button>
        </div>
      </div>
    </div>
  );
}

function BillTab() {
  const { term, user } = useAuth();
  const online = useConnection();
  const campuses = useLoad('/campuses');
  const [campus, setCampus] = useState('');
  const [result, setResult] = useState<any>(null);
  const { busy, error, run } = useAction();
  const go = () => {
    if (!confirm('Create the bill for every active pupil who has not been billed this term? Unpaid balances from earlier terms are added as arrears.')) return;
    run(async () => setResult(await api('/bills/generate', { body: { campus_id: campus || undefined } })));
  };
  return (
    <div className="card stack">
      <h2>Bill the term</h2>
      {term ? <p>Creates one bill for every active pupil for <strong>Term {term.number}, {term.year_name}</strong>: compulsory fees, plus optional items the pupil takes, minus discounts, plus any unpaid balance from earlier terms (shown as "Arrears brought forward").</p>
        : <Banner kind="info">Set a current term first.</Banner>}
      <p className="muted small">Safe to run again: pupils who already have a bill are skipped. A pupil's bill can be regenerated from their profile while it has no payments.</p>
      {user!.role === 'owner' && <Field label="Which campus"><select value={campus} onChange={(e) => setCampus(e.target.value)}><option value="">All campuses</option>{campuses.data?.campuses.map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>}
      <Banner>{error}</Banner>
      {result && <Banner kind="ok">Billed {result.created} pupils ({mk(result.total_billed)} in total). {result.skipped} already had a bill.</Banner>}
      <button className="btn" disabled={busy || !term || !online} onClick={go}>{busy ? 'Billing…' : online ? 'Bill the term' : 'Needs a connection'}</button>
      {!online && <p className="muted small">Billing needs the internet. Try again when the phone is connected.</p>}
    </div>
  );
}

function DefaultersTab() {
  const { user } = useAuth();
  const [campus, setCampus] = useState('');
  const [cls, setCls] = useState('');
  const [stream, setStream] = useState('');
  const [minBal, setMinBal] = useState('');
  const { modules } = useAuth();
  const campuses = useLoad('/campuses');
  const classes = useLoad('/classes');
  const streams = useLoad(`/streams${campus ? `?campus_id=${campus}` : ''}`);
  const qs = new URLSearchParams();
  if (campus) qs.set('campus_id', campus);
  if (cls) qs.set('class_id', cls);
  if (stream) qs.set('stream_id', stream);
  if (Number(minBal) > 0) qs.set('min_balance', String(Number(minBal.replace(/,/g, ''))));
  const d = useLoad(`/reports/defaulters?${qs}`);
  const campusName = campuses.data?.campuses.find((x: any) => x.id === campus)?.name;
  const className = classes.data?.classes.find((x: any) => x.id === cls)?.name;
  const streamName = (() => { const x = streams.data?.streams.find((t: any) => t.id === stream); return x ? `${x.class_name} ${x.name}` : 'Stream'; })();
  return (
    <div className="stack">
      <Filters chips={[
        ...(campus ? [{ label: campusName ?? 'Campus', clear: () => { setCampus(''); setStream(''); } }] : []),
        ...(cls ? [{ label: className ?? 'Class', clear: () => { setCls(''); setStream(''); } }] : []),
        ...(stream ? [{ label: streamName, clear: () => setStream('') }] : []),
        ...(Number(minBal) > 0 ? [{ label: `At least ${mk(Number(minBal))}`, clear: () => setMinBal('') }] : []),
      ]}>
        {user!.role === 'owner' && <Field label="Campus"><select value={campus} onChange={(e) => { setCampus(e.target.value); setStream(''); }}><option value="">All</option>{campuses.data?.campuses.map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>}
        <Field label="Class"><select value={cls} onChange={(e) => { setCls(e.target.value); setStream(''); }}><option value="">All</option>{classes.data?.classes.map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
        <Field label="Stream"><select value={stream} onChange={(e) => setStream(e.target.value)}><option value="">All</option>{streams.data?.streams.filter((s: any) => !cls || s.class_id === cls).map((s: any) => <option key={s.id} value={s.id}>{s.class_name} {s.name}</option>)}</select></Field>
        <Field label="Owes at least (MK)"><input inputMode="numeric" value={minBal} onChange={(e) => setMinBal(e.target.value.replace(/[^0-9]/g, ''))} placeholder="0" /></Field>
      </Filters>
      <Banner>{d.error}</Banner>
      <div className="card">
        {d.loading && !d.data ? <Loading /> : <>
          <div className="row between" style={{ marginBottom: 8 }}>
            <p style={{ margin: 0 }}><strong>{d.data?.defaulters.length}</strong> pupils owe a total of <strong className="owed">{mk(d.data?.total_owed ?? 0)}</strong></p>
            <div className="row no-print">{modules.messages && ['owner', 'head', 'bursar'].includes(user!.role) && <Link className="btn small" to={`/messages?${new URLSearchParams({ ...(campus ? { campus_id: campus } : {}), ...(cls ? { class_id: cls } : {}), ...(stream ? { stream_id: stream } : {}), ...(Number(minBal) > 0 ? { min: minBal } : {}) })}`}>Send reminders</Link>}
            <button className="btn secondary small" onClick={() => window.print()}>Print list</button></div>
          </div>
          {d.data?.defaulters.length === 0 ? <Empty>Nobody owes anything.</Empty> : (
            <>
              <div className="table-wrap only-wide"><table><thead><tr><th>Pupil</th><th>Class</th><th>Parent phone</th><th className="num">Owes</th></tr></thead><tbody>
                {d.data.defaulters.map((p: any) => (
                  <tr key={p.id}><td><Link to={`/pupils/${p.id}`}>{fullName(p)}</Link><div className="muted small">No. {p.admission_no}</div></td><td>{p.class_name} {p.stream_name}</td>
                    <td>{p.guardian_phone ? <a className="tel" href={`tel:${p.guardian_phone}`}>{p.guardian_phone}</a> : ''}<div className="muted small">{p.guardian_name}</div></td><td className="num owed">{mk(p.balance)}{p.instalment && <div className="muted small">{p.instalment.text.replace(/\.$/, '')}</div>}</td></tr>
                ))}</tbody></table></div>
              <div className="only-narrow">{d.data.defaulters.map((p: any) => (
                <div className="crow" key={p.id}>
                  <div className="l1"><Link to={`/pupils/${p.id}`}>{fullName(p)}</Link><span className="owed">{mk(p.balance)}</span></div>
                  <div className="l2">{p.class_name} {p.stream_name} &middot; No. {p.admission_no}</div>
                  {p.instalment && <div className="l2">{p.instalment.text.replace(/\.$/, '')}</div>}
                  <div className="l2">{p.guardian_name} {p.guardian_phone && <>&middot; <a className="tel" href={`tel:${p.guardian_phone}`}>{p.guardian_phone}</a></>}</div>
                </div>))}</div>
            </>
          )}
        </>}
      </div>
    </div>
  );
}

function CollectionsTab() {
  const { data, error, loading } = useLoad('/reports/collections');
  if (loading && !data) return <Loading />;
  const block = (title: string, b: any) => (
    <div className="card">
      <h2>{title}</h2>
      <p className="value paid" style={{ fontSize: '1.4rem', fontWeight: 700, margin: '0 0 8px' }}>{mk(b.total)} <span className="muted small" style={{ fontWeight: 400 }}>({b.count} payments)</span></p>
      <h3>By method</h3>
      {b.by_method.length === 0 ? <p className="muted small">Nothing collected.</p> : <table><tbody>{b.by_method.map((m: any) => <tr key={m.method}><td>{methodLabel(m.method)} <span className="muted small">({m.count})</span></td><td className="num">{mk(m.total)}</td></tr>)}</tbody></table>}
      <h3 style={{ marginTop: 10 }}>By campus</h3>
      {b.by_campus.length === 0 ? <p className="muted small">Nothing collected.</p> : <table><tbody>{b.by_campus.map((m: any) => <tr key={m.campus_name}><td>{m.campus_name} <span className="muted small">({m.count})</span></td><td className="num">{mk(m.total)}</td></tr>)}</tbody></table>}
    </div>
  );
  return <div className="stack"><Banner>{error}</Banner>{data && <>{block(`Today (${fmtDate(data.date)})`, data.today)}{block('This term', data.term)}</>}</div>;
}
