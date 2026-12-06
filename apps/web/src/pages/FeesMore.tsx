import { ChangeEvent, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { useAuth } from '../auth';
import { Banner, Empty, Field, Loading, useAction, useLoad } from '../ui';
import { fmtShort, METHODS, methodLabel, mk, todayLocal } from '../format';
import { useConnection } from '../offline';

const monthLabel = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString('en-GB', { month: 'short', year: '2-digit', timeZone: 'UTC' });
const digits = (s: string) => s.replace(/[^0-9]/g, '');

// ---------------------------------------------------------------- expenses
export function ExpensesTab() {
  const { user } = useAuth();
  const isOwner = user!.role === 'owner';
  const cats = useLoad('/expense-categories');
  const campuses = useLoad('/campuses');
  const [limit, setLimit] = useState(30);
  const list = useLoad(`/expenses?limit=${limit}`);
  const { busy, error, run, setError } = useAction();
  const [f, setF] = useState({ campus_id: '', category_id: '', amount: '', paid_to: '', method: 'cash', reference: '', spent_on: todayLocal(), note: '' });
  const [ok, setOk] = useState('');
  const [newCat, setNewCat] = useState('');
  const [voiding, setVoiding] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const online = useConnection();
  const active = cats.data?.categories.filter((c: any) => c.is_active) ?? [];
  const canEditCats = isOwner || user!.role === 'head';
  const set = (k: string) => (e: ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });
  const save = () => run(async () => {
    await api('/expenses', { body: { campus_id: f.campus_id || undefined, category_id: f.category_id, amount: Number(f.amount), paid_to: f.paid_to, method: f.method, reference: f.reference, spent_on: f.spent_on, note: f.note } });
    setF({ ...f, amount: '', paid_to: '', reference: '', note: '' }); setOk('Expense saved.'); list.reload();
  });
  const addCat = () => run(async () => { await api('/expense-categories', { body: { name: newCat } }); setNewCat(''); cats.reload(); });
  const doVoid = (id: string) => run(async () => { await api(`/expenses/${id}/void`, { body: { reason } }); setVoiding(null); setReason(''); list.reload(); });
  return (
    <div className="stack">
      <div className="card stack">
        <h2>Record an expense</h2>
        <Banner>{error}</Banner><Banner kind="ok">{ok}</Banner>
        <div className="form">
          {isOwner && <Field label="Campus"><select value={f.campus_id} onChange={set('campus_id')}><option value="">Choose…</option>{campuses.data?.campuses.map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>}
          <Field label="Category"><select value={f.category_id} onChange={set('category_id')}><option value="">Choose…</option>{active.map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
          <Field label="Amount (MK)"><input inputMode="numeric" value={f.amount} onChange={(e) => setF({ ...f, amount: digits(e.target.value) })} placeholder="25000" /></Field>
          <Field label="Paid to"><input value={f.paid_to} onChange={set('paid_to')} placeholder="Shop, person or company" /></Field>
          <Field label="Paid by"><select value={f.method} onChange={set('method')}>{METHODS.map((m) => <option key={m} value={m}>{methodLabel(m)}</option>)}</select></Field>
          {f.method !== 'cash' && <Field label="Reference or transaction number"><input value={f.reference} onChange={set('reference')} /></Field>}
          <Field label="Date"><input type="date" max={todayLocal()} value={f.spent_on} onChange={set('spent_on')} /></Field>
          <Field label="Note (optional)" className="full"><input value={f.note} onChange={set('note')} maxLength={300} /></Field>
        </div>
        <button className="btn" disabled={busy || !online || !f.category_id || !f.amount || !f.paid_to || (isOwner && !f.campus_id)} onClick={save}>{busy ? 'Saving…' : 'Save expense'}</button>
        {canEditCats && <details><summary className="small">Edit categories</summary>
          <div className="stack" style={{ marginTop: 8 }}>
            <div className="row">{cats.data?.categories.map((c: any) => (
              <span key={c.id} className={`badge ${c.is_active ? '' : 'warn'}`}>{c.name}{' '}
                <button className="linklike" onClick={() => run(async () => { await api(`/expense-categories/${c.id}`, { method: 'PATCH', body: { is_active: !c.is_active } }); cats.reload(); })}>{c.is_active ? 'switch off' : 'switch on'}</button></span>))}</div>
            <div className="row"><div className="grow"><input aria-label="New category" value={newCat} onChange={(e) => setNewCat(e.target.value)} placeholder="New category" /></div>
              <button className="btn secondary" disabled={busy || newCat.trim().length < 2} onClick={addCat}>Add</button></div>
          </div></details>}
      </div>
      <div className="card">
        <div className="row between"><h2>Latest expenses</h2>{list.data && <span className="muted small">Total (not voided): <strong>{mk(list.data.total)}</strong></span>}</div>
        {list.loading && !list.data ? <Loading /> : list.data?.expenses.length === 0 ? <Empty>No expenses yet.</Empty> : <>
          {list.data?.expenses.map((x: any) => (
            <div key={x.id} className={`crow ${x.voided_at ? 'voided' : ''}`}>
              <div className="l1"><span>{x.paid_to}</span><span>{mk(x.amount)}</span></div>
              <div className="l2">{fmtShort(x.spent_on)} &middot; {x.category_name} &middot; {methodLabel(x.method)}{x.reference ? ` ${x.reference}` : ''} &middot; {x.campus_name}</div>
              {x.voided_at ? <div className="l2">Voided: {x.void_reason}</div> : voiding === x.id ? (
                <div className="row" style={{ marginTop: 6 }}><div className="grow"><input aria-label="Reason for voiding" placeholder="Reason" value={reason} onChange={(e) => setReason(e.target.value)} /></div>
                  <button className="btn danger small" disabled={busy || reason.trim().length < 3} onClick={() => doVoid(x.id)}>Void</button>
                  <button className="btn secondary small" onClick={() => setVoiding(null)}>Cancel</button></div>
              ) : <button className="linklike muted small" onClick={() => { setVoiding(x.id); setReason(''); setError(''); }}>Void</button>}
            </div>))}
          {list.data?.expenses.length === limit && <div className="row" style={{ justifyContent: 'center', marginTop: 10 }}><button className="btn secondary small" onClick={() => setLimit(limit + 30)}>Show more</button></div>}
        </>}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- cash flow
function FlowChart({ months }: { months: { month: string; money_in: number; money_out: number }[] }) {
  const max = Math.max(1, ...months.flatMap((m) => [m.money_in, m.money_out]));
  const W = 320, H = 150, pad = 22, bw = Math.min(26, (W - 2 * pad) / months.length / 2.6);
  const step = (W - 2 * pad) / months.length;
  const h = (v: number) => Math.max(v > 0 ? 2 : 0, (v / max) * (H - 2 * pad));
  return (
    <svg className="chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Money in and out by month: ${months.map((m) => `${monthLabel(m.month)} in ${mk(m.money_in)}, out ${mk(m.money_out)}`).join('; ')}`}>
      <line className="chart-grid" x1={pad} x2={W - pad} y1={H - pad} y2={H - pad} />
      {months.map((m, i) => {
        const cx = pad + step * i + step / 2;
        return (
          <g key={m.month}>
            <rect className="chart-bar" x={cx - bw - 1} y={H - pad - h(m.money_in)} width={bw} height={h(m.money_in)} rx={2} />
            <rect className="chart-bar-out" x={cx + 1} y={H - pad - h(m.money_out)} width={bw} height={h(m.money_out)} rx={2} />
            <text className="chart-tick" x={cx} y={H - 6} textAnchor="middle" fontSize="10">{monthLabel(m.month)}</text>
          </g>);
      })}
    </svg>
  );
}

export function CashFlowTab() {
  const { user, labels } = useAuth();
  const terms = useLoad('/terms');
  const campuses = useLoad('/campuses');
  const [term, setTerm] = useState('');
  const [campus, setCampus] = useState('');
  const qs = new URLSearchParams();
  if (term) qs.set('term_id', term);
  if (campus) qs.set('campus_id', campus);
  const d = useLoad(`/reports/cash-flow?${qs}`);
  const data = d.data;
  return (
    <div className="stack">
      <div className="card form">
        <Field label={labels.term}><select value={term} onChange={(e) => setTerm(e.target.value)}><option value="">Current</option>{terms.data?.terms.map((t: any) => <option key={t.id} value={t.id}>{labels.term} {t.number}, {t.year_name}</option>)}</select></Field>
        {user!.role === 'owner' && <Field label="Campus"><select value={campus} onChange={(e) => setCampus(e.target.value)}><option value="">All campuses</option>{campuses.data?.campuses.map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>}
      </div>
      <Banner>{d.error}</Banner>
      {d.loading && !data ? <Loading /> : data && <>
        <div className="grid">
          <div className="stat"><div className="label">Money in</div><div className="value paid">{mk(data.money_in)}</div></div>
          <div className="stat"><div className="label">Money out</div><div className="value owed">{mk(data.money_out)}</div></div>
          <div className="stat"><div className="label">Left over</div><div className={`value ${data.net < 0 ? 'owed' : ''}`}>{mk(data.net)}</div></div>
        </div>
        <div className="card">
          <h2>By month</h2>
          {data.months.length === 0 ? <Empty>Nothing recorded in this {labels.term.toLowerCase()} yet.</Empty> : <>
            <FlowChart months={data.months} />
            <div className="row small" style={{ gap: 14 }}><span><span className="swatch in" aria-hidden="true" /> Money in (payments)</span><span><span className="swatch out" aria-hidden="true" /> Money out (expenses)</span></div>
            <div className="table-wrap"><table><thead><tr><th>Month</th><th className="num">In</th><th className="num">Out</th><th className="num">Left</th></tr></thead><tbody>
              {data.months.map((m: any) => <tr key={m.month}><td>{monthLabel(m.month)}</td><td className="num paid">{mk(m.money_in)}</td><td className="num owed">{mk(m.money_out)}</td><td className="num">{mk(m.net)}</td></tr>)}</tbody></table></div></>}
        </div>
        <div className="card"><h2>By campus</h2>
          <div className="table-wrap"><table><thead><tr><th>Campus</th><th className="num">In</th><th className="num">Out</th><th className="num">Left</th></tr></thead><tbody>
            {data.by_campus.map((c: any) => <tr key={c.campus_id}><td>{c.campus_name}</td><td className="num">{mk(c.money_in)}</td><td className="num">{mk(c.money_out)}</td><td className="num">{mk(c.net)}</td></tr>)}</tbody></table></div></div>
        {data.by_category.length > 0 && <div className="card"><h2>Where the money went</h2>
          {data.by_category.map((c: any) => <div className="crow" key={c.category_name}><div className="l1"><span>{c.category_name}</span><span>{mk(c.total)}</span></div></div>)}</div>}
        <div className="card"><h2>Every {labels.term.toLowerCase()}</h2>
          <div className="table-wrap"><table><thead><tr><th>{labels.term}</th><th className="num">In</th><th className="num">Out</th><th className="num">Left</th></tr></thead><tbody>
            {data.terms.map((t: any) => <tr key={t.id}><td>{labels.term} {t.number}, {t.year_name}</td><td className="num">{mk(t.money_in)}</td><td className="num">{mk(t.money_out)}</td><td className="num">{mk(t.net)}</td></tr>)}</tbody></table></div>
          <p className="muted small" style={{ marginTop: 8 }}>Money in counts payments for the {labels.term.toLowerCase()} they were taken for. Money out counts expenses dated inside the {labels.term.toLowerCase()}. Voided payments and expenses are left out.</p></div>
      </>}
    </div>
  );
}

// ---------------------------------------------------------------- statement import
type MapKey = 'date' | 'amount' | 'reference' | 'txn_id';
const MAP_LABEL: Record<MapKey, string> = { date: 'Date', amount: 'Amount received', reference: 'Reference or details (where the admission number is)', txn_id: 'Transaction ID' };
const STATUS_BADGE: Record<string, [string, string]> = { matched: ['paid', 'Match'], unmatched: ['warn', 'No match'], duplicate: ['owed', 'Already recorded'], invalid: ['owed', 'Cannot read'], ignored: ['', 'Not received'] };

/** First-time guess from the header names; the person still checks it. */
function guessMapping(cols: string[]): Record<MapKey, number> {
  const find = (re: RegExp, skip: number[] = []) => cols.findIndex((c, i) => !skip.includes(i) && re.test(c));
  const date = find(/date|time/i);
  const txn_id = find(/trans|txn|\bid\b|receipt/i, [date]);
  const amount = find(/amount|credit|received|paid in/i, [date, txn_id]);
  const reference = find(/detail|reference|ref|narrat|descr|message|note/i, [date, txn_id, amount]);
  return { date, amount, reference, txn_id };
}
export function ImportTab() {
  const [csv, setCsv] = useState('');
  const [fileName, setFileName] = useState('');
  const [parsed, setParsed] = useState<any>(null);
  const [map, setMap] = useState<Record<MapKey, number>>({ date: -1, amount: -1, reference: -1, txn_id: -1 });
  const [method, setMethod] = useState('airtel_money');
  const [match, setMatch] = useState<any>(null);
  const [ticked, setTicked] = useState<Set<number>>(new Set());
  const [done, setDone] = useState<any>(null);
  const { busy, error, run, setError } = useAction();
  const online = useConnection();
  const onFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(''); setParsed(null); setMatch(null); setDone(null);
    if (file.size > 2 * 1024 * 1024) { setError('The file is too big (2 MB at most).'); return; }
    const text = await file.text();
    setCsv(text); setFileName(file.name);
    const r = await run(() => api('/import/parse', { body: { csv: text } }));
    if (r) {
      setParsed(r);
      setMap(r.mapping ?? guessMapping(r.columns));
      if (r.method) setMethod(r.method);
    }
  };
  const ready = Object.values(map).every((v) => v >= 0);
  const doMatch = async () => {
    const r = await run(() => api('/import/match', { body: { csv, mapping: map, method, remember: true } }));
    if (r) { setMatch(r); setTicked(new Set(r.rows.filter((x: any) => x.status === 'matched').map((x: any) => x.row))); }
  };
  const chosen = useMemo(() => (match?.rows ?? []).filter((x: any) => ticked.has(x.row)), [match, ticked]);
  const commit = async () => {
    const r = await run(() => api('/import/commit', { body: { method, rows: chosen.map((x: any) => ({ pupil_id: x.pupil.id, amount: x.amount, date: x.date, txn_id: x.txn_id })) } }));
    if (r) { setDone(r); setMatch(null); setParsed(null); setCsv(''); }
  };
  const reset = () => { setCsv(''); setParsed(null); setMatch(null); setDone(null); setFileName(''); setError(''); };
  useEffect(() => { if (done) window.scrollTo({ top: 0 }); }, [done]);
  return (
    <div className="stack">
      <Banner>{error}</Banner>
      {done && <div className="card stack"><Banner kind="ok">Recorded {done.recorded} {done.recorded === 1 ? 'payment' : 'payments'}, {mk(done.total)} in all. Each one has a receipt.{done.skipped.length > 0 && ` ${done.skipped.length} already recorded and left out.`}</Banner>
        <div className="row">{done.receipts.slice(0, 8).map((r: any) => <Link key={r.id} className="badge" to={`/receipts/${r.id}`}>{r.receipt_no}</Link>)}</div>
        <div><button className="btn" onClick={reset}>Import another file</button></div></div>}
      {!done && !match && <div className="card stack">
        <h2>Import a mobile-money statement</h2>
        <p className="muted small">Download the statement as a CSV from Airtel Money or TNM Mpamba (up to 2 MB). Parents pay with the admission number as the reference, so each payment can be matched to a pupil. Nothing is recorded until you tick the rows and confirm.</p>
        <Field label="Statement file (CSV)"><input type="file" accept=".csv,text/csv,text/plain" onChange={onFile} /></Field>
        {parsed && <>
          <p className="small"><strong>{fileName}</strong>: {parsed.row_count} rows. {parsed.mapping ? 'Columns remembered from last time; check them.' : 'Choose which column is which.'}</p>
          <div className="form">
            {(Object.keys(MAP_LABEL) as MapKey[]).map((k) => (
              <Field key={k} label={MAP_LABEL[k]}><select value={map[k]} onChange={(e) => setMap({ ...map, [k]: Number(e.target.value) })}>
                <option value={-1}>Choose…</option>{parsed.columns.map((c: string, i: number) => <option key={i} value={i}>{c || `Column ${i + 1}`}</option>)}</select></Field>))}
            <Field label="This statement is from"><select value={method} onChange={(e) => setMethod(e.target.value)}><option value="airtel_money">Airtel Money</option><option value="tnm_mpamba">TNM Mpamba</option></select></Field>
          </div>
          <div className="table-wrap"><table><thead><tr>{parsed.columns.map((c: string, i: number) => <th key={i}>{c}</th>)}</tr></thead><tbody>
            {parsed.sample.map((r: string[], i: number) => <tr key={i}>{parsed.columns.map((_: string, j: number) => <td key={j}>{r[j]}</td>)}</tr>)}</tbody></table></div>
          <button className="btn" disabled={!ready || busy} onClick={doMatch}>{busy ? 'Matching…' : 'Find matches'}</button>
        </>}
      </div>}
      {!done && match && <div className="card stack">
        <h2>Check the matches</h2>
        <div className="row small">{Object.entries(match.counts).filter(([, n]) => (n as number) > 0).map(([k, n]) => <span key={k} className={`badge ${STATUS_BADGE[k][0]}`}>{n as number} {STATUS_BADGE[k][1].toLowerCase()}</span>)}</div>
        {match.rows.map((x: any) => (
          <div className="crow" key={x.row}>
            <div className="l1">
              <label className="check" style={{ fontWeight: 600 }}><input type="checkbox" disabled={x.status !== 'matched'} checked={ticked.has(x.row)}
                onChange={(e) => { const n = new Set(ticked); if (e.target.checked) n.add(x.row); else n.delete(x.row); setTicked(n); }} aria-label={`Record row ${x.row}`} />
                <span>{x.pupil ? x.pupil.name : 'Unknown'}</span></label>
              <span>{x.amount !== null ? mk(x.amount) : ''}</span>
            </div>
            <div className="l2"><span className={`badge ${STATUS_BADGE[x.status][0]}`}>{STATUS_BADGE[x.status][1]}</span> {x.date ? fmtShort(x.date) : ''} &middot; {x.txn_id || 'no ID'}{x.pupil ? ` · No. ${x.pupil.admission_no} · ${x.pupil.class}` : ''}</div>
            <div className="l2">{x.note ? `${x.note}. ` : ''}{x.text}</div>
          </div>))}
        <div className="sticky-save">
          <button className="btn" disabled={busy || !online || chosen.length === 0} onClick={commit}>{busy ? 'Recording…' : `Record ${chosen.length} ${chosen.length === 1 ? 'payment' : 'payments'} (${mk(chosen.reduce((s: number, x: any) => s + x.amount, 0))})`}</button>
          <button className="btn secondary" onClick={() => setMatch(null)}>Back to the columns</button>
        </div>
      </div>}
    </div>
  );
}

// ---------------------------------------------------------------- instalment plan
type Item = { percent: string; amount: string; due_date: string };
export function InstalmentsTab() {
  const { user, labels, term } = useAuth();
  const isOwner = user!.role === 'owner';
  const { data, reload, loading } = useLoad('/instalments');
  const [items, setItems] = useState<Item[]>([]);
  const { busy, error, run } = useAction();
  const [ok, setOk] = useState('');
  useEffect(() => { if (data) setItems((data.plan ?? []).map((i: any) => ({ percent: i.percent ? String(i.percent) : '', amount: i.amount ? String(i.amount) : '', due_date: i.due_date ?? '' }))); }, [data]);
  const set = (i: number, k: keyof Item, v: string) => setItems(items.map((x, j) => (j === i ? { ...x, [k]: k === 'due_date' ? v : digits(v), ...(k === 'percent' && v ? { amount: '' } : {}), ...(k === 'amount' && v ? { percent: '' } : {}) } : x)));
  const save = () => run(async () => {
    await api('/instalments', { method: 'PUT', body: { term_id: data.term_id, items: items.map((x) => ({ percent: x.percent ? Number(x.percent) : undefined, amount: x.amount ? Number(x.amount) : undefined, due_date: x.due_date || undefined })) } });
    setOk('Saved.'); reload();
  });
  if (loading && !data) return <Loading />;
  return (
    <div className="card stack">
      <h2>Instalments for {labels.term} {data?.term_number ?? term?.number}</h2>
      <p className="muted small">Optional. Families can still pay any amount at any time. When a plan is set, reminders and the Who owes list say which instalment a family is on, for example "Instalment 2 of 3 due 15 Feb". Give each instalment a percent or an amount, or leave both empty for equal shares. A due date is optional. With no instalments, nothing changes.</p>
      <Banner>{error}</Banner><Banner kind="ok">{ok}</Banner>
      {items.length === 0 && <Empty>No instalment plan for this {labels.term.toLowerCase()}.</Empty>}
      {items.map((x, i) => (
        <div className="form" key={i}>
          <div><strong>Instalment {i + 1}</strong></div>
          <Field label="Percent of the fees"><input inputMode="numeric" disabled={!isOwner} value={x.percent} onChange={(e) => set(i, 'percent', e.target.value)} placeholder="e.g. 50" /></Field>
          <Field label="or Amount (MK)"><input inputMode="numeric" disabled={!isOwner} value={x.amount} onChange={(e) => set(i, 'amount', e.target.value)} /></Field>
          <Field label="Due date (optional)"><input type="date" disabled={!isOwner} value={x.due_date} onChange={(e) => set(i, 'due_date', e.target.value)} /></Field>
        </div>))}
      {isOwner ? <div className="row">
        <button className="btn secondary" disabled={items.length >= 12} onClick={() => setItems([...items, { percent: '', amount: '', due_date: '' }])}>Add an instalment</button>
        {items.length > 0 && <button className="btn secondary" onClick={() => setItems(items.slice(0, -1))}>Remove the last</button>}
        <button className="btn" disabled={busy} onClick={save}>Save plan</button></div> : <p className="muted small">Only the owner can change the plan.</p>}
    </div>
  );
}

// ---------------------------------------------------------------- downloads ("your data is yours")
export function DownloadsPanel() {
  const { labels } = useAuth();
  const ds = useLoad('/export/datasets');
  const terms = useLoad('/terms');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState(todayLocal());
  const [term, setTerm] = useState('');
  const termId = term || terms.data?.terms.find((t: any) => t.is_current)?.id || '';
  if (ds.loading && !ds.data) return <Loading />;
  return (
    <div className="card stack">
      <h2>Download your data</h2>
      <p className="muted small">Your data is yours. Each file opens in Excel or Google Sheets. Every download is recorded.</p>
      {ds.data?.datasets.map((d: any) => {
        const q = new URLSearchParams();
        if (d.params.includes('range')) { if (from) q.set('from', from); if (to) q.set('to', to); }
        if (d.params.includes('term') && termId) q.set('term_id', termId);
        return (
          <div className="crow" key={d.key}>
            <div className="l1"><span>{d.label}</span><a className="btn secondary small" href={`/api/export/${d.key}.csv${q.toString() ? `?${q}` : ''}`} download>Download CSV</a></div>
            {d.params.includes('range') && <div className="form" style={{ marginTop: 6 }}>
              <Field label="From (blank = from the start)"><input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
              <Field label="To"><input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field></div>}
            {d.params.includes('term') && <div style={{ marginTop: 6 }}><Field label={labels.term}><select value={termId} onChange={(e) => setTerm(e.target.value)}>
              {terms.data?.terms.map((t: any) => <option key={t.id} value={t.id}>{labels.term} {t.number}, {t.year_name}</option>)}</select></Field></div>}
          </div>);
      })}
      {ds.data?.zip && <div className="stack"><hr style={{ border: 0, borderTop: '1px solid var(--line)', width: '100%' }} />
        <div><strong>Everything</strong><p className="muted small">One ZIP with every file above for all campuses, and a results file for each term.</p>
          <a className="btn" href="/api/export/all.zip" download>Download everything (ZIP)</a></div></div>}
      <p className="muted small">Dates in the files are written like 2026-12-06. Money is in whole kwacha.</p>
    </div>
  );
}
export const DownloadsTab = DownloadsPanel;
