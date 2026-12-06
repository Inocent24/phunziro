import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api } from '../api';
import { useAuth } from '../auth';
import { Banner, Empty, ErrorBack, Field, Fold, Loading, useAction, useLoad } from '../ui';
import { useConnection } from '../offline';
import { fmtDate, fmtShort, fullName, methodLabel, mk, STATUS_LABEL } from '../format';
import PayForm from './PayForm';

export default function PupilProfile() {
  const { id } = useParams();
  const { user, canFees, modules, labels } = useAuth();
  const pupil = useLoad(`/pupils/${id}`);
  const stmt = useLoad(canFees ? `/pupils/${id}/statement` : null);
  const opt = useLoad(canFees ? `/pupils/${id}/optional-items` : null);
  const disc = useLoad(canFees ? `/pupils/${id}/discounts` : null);
  const streams = useLoad('/streams');
  const att = useLoad(modules.attendance && user!.role !== 'bursar' ? `/pupils/${id}/attendance` : null);
  const { busy, error, run } = useAction();
  const online = useConnection();
  const [showPay, setShowPay] = useState(false);
  const [move, setMove] = useState('');
  const [voidId, setVoidId] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [dKind, setDKind] = useState('bursary');
  const [dMode, setDMode] = useState<'fixed' | 'percent'>('fixed');
  const [dVal, setDVal] = useState('');
  const [dNote, setDNote] = useState('');
  if (pupil.loading && !pupil.data) return <Loading />;
  if (pupil.error) return <ErrorBack error={pupil.error} to="/pupils" label="Back to pupils" />;
  const p = pupil.data.pupil, guardians = pupil.data.guardians;
  const canWrite = user!.role === 'owner' || user!.role === 'head';
  const reloadAll = () => { pupil.reload(); stmt.reload(); opt.reload(); disc.reload(); };
  const s = stmt.data;
  const showStatement = () => { document.getElementById('statement')?.scrollIntoView({ behavior: 'smooth' }); };

  const setStatus = (status: string) => run(async () => { await api(`/pupils/${id}/status`, { body: { status } }); reloadAll(); });
  const moveStream = () => run(async () => { await api(`/pupils/${id}/move`, { body: { stream_id: move } }); setMove(''); reloadAll(); });
  const toggleOpt = (itemId: string, on: boolean) => run(async () => {
    const ids = (opt.data.items as any[]).filter((i) => (i.id === itemId ? on : i.taken)).map((i) => i.id);
    await api(`/pupils/${id}/optional-items`, { method: 'PUT', body: { fee_item_ids: ids } }); opt.reload();
  });
  const addDiscount = () => run(async () => {
    const n = Number(dVal.replace(/,/g, ''));
    await api(`/pupils/${id}/discounts`, { body: { kind: dKind, ...(dMode === 'fixed' ? { fixed_amount: n } : { percent: n }), note: dNote } });
    setDVal(''); setDNote(''); disc.reload();
  });
  const delDiscount = (did: string) => run(async () => { await api(`/discounts/${did}`, { method: 'DELETE' }); disc.reload(); });
  const doVoid = () => run(async () => { await api(`/payments/${voidId}/void`, { body: { reason } }); setVoidId(null); setReason(''); reloadAll(); });
  const regenerate = (billId: string) => run(async () => { await api(`/bills/${billId}/regenerate`, { body: {} }); reloadAll(); });

  const balanceLine = (b: number) => (b < 0 ? `Credit ${mk(-b)}` : `Balance ${mk(b)}`);
  const takenItems = (opt.data?.items as any[] | undefined)?.filter((i) => i.taken) ?? [];
  const payActions = (pay: any) => (
    <div className="row row-actions no-print">
      <Link className="btn secondary small" to={`/receipts/${pay.id}`}>Receipt</Link>
      {!pay.voided_at && <button className="btn secondary small" disabled={!online} title={online ? '' : 'Needs a connection'} onClick={() => setVoidId(pay.id)}>Void…</button>}
    </div>
  );

  return (
    <div className="stack">
      <div className="card">
        <div className="row between">
          <div>
            <h1 style={{ marginBottom: 2 }}>{fullName(p)}</h1>
            <div className="muted">{p.class_name} {p.stream_name} &middot; {p.campus_name}</div>
          </div>
          <span className={`badge ${p.status === 'active' ? 'paid' : 'warn'}`}>{STATUS_LABEL[p.status]}</span>
        </div>
        <div className="row" style={{ marginTop: 10 }}>
          <div><div className="muted small">Admission number (payment reference)</div><strong style={{ fontSize: '1.2rem' }}>{p.admission_no}</strong></div>
          {s && <div style={{ marginLeft: 'auto', textAlign: 'right' }}>
            <div className="muted small">{s.balance < 0 ? 'Credit' : 'Owes'}</div>
            <strong className={s.balance > 0 ? 'owed' : 'paid'} style={{ fontSize: '1.2rem', whiteSpace: 'nowrap' }}>{mk(Math.abs(s.balance))}</strong></div>}
        </div>
        <div className="row no-print" style={{ marginTop: 12 }}>
          {canFees && s && <button className="btn" aria-expanded={showPay} onClick={() => setShowPay(!showPay)}>{showPay ? 'Close' : 'Record payment'}</button>}
          {canFees && s && <button className="btn secondary" onClick={showStatement}>Statement</button>}
          {canWrite && <Link className="btn secondary" to={`/pupils/${id}/edit`}>Edit details</Link>}
        </div>
        {showPay && canFees && <div className="no-print" style={{ marginTop: 12 }}><PayForm pupilId={id!} reference={p.admission_no} onDone={reloadAll} /></div>}
      </div>
      <Banner>{error}</Banner>

      {canFees && s && <div className="card" id="statement">
        <div className="row between"><h2>Fee statement</h2><button className="btn secondary small no-print" onClick={() => window.print()}>Print</button></div>
        <p className="small muted">Payment reference for Airtel Money and TNM Mpamba: <strong>{p.admission_no}</strong></p>
        {s.bills.length === 0 && <Empty>No bill yet. Use "Bill the term" in Fees.</Empty>}
        {s.bills.map((b: any) => (
          <div key={b.id} style={{ marginBottom: 14 }}>
            <h3>Term {b.term_number}, {b.year_name}</h3>
            <table><tbody>
              {b.lines.map((l: any, i: number) => <tr key={i}><td>{l.description}</td><td className={`num ${l.amount < 0 ? 'paid' : ''}`}>{mk(l.amount)}</td></tr>)}
              <tr className="total"><th>Bill total</th><th className="num">{mk(b.total)}</th></tr>
            </tbody></table>
            {canWrite || user!.role === 'bursar' ? <button className="btn secondary small no-print" style={{ marginTop: 8 }} disabled={busy || !online || b.paid_in_term > 0} onClick={() => regenerate(b.id)} title={!online ? 'Needs a connection' : b.paid_in_term > 0 ? 'Payments exist, so this bill is locked' : ''}>Regenerate bill</button> : null}
          </div>
        ))}
        <h3>Payments</h3>
        {s.payments.length === 0 && <p className="muted small">No payments yet.</p>}
        <div className="table-wrap only-wide"><table><tbody>
          {s.payments.map((pay: any) => (
            <tr key={pay.id} className={pay.voided_at ? 'voided' : ''}>
              <td>{fmtDate(pay.paid_on)}<div className="small muted">{pay.receipt_no}</div></td>
              <td>{methodLabel(pay.method)}{pay.reference && <div className="small muted">{pay.reference}</div>}{pay.voided_at && <div className="small owed" style={{ textDecoration: 'none' }}>Voided: {pay.void_reason}</div>}</td>
              <td className="num">{mk(pay.amount)}</td>
              <td className="no-print">{payActions(pay)}</td>
            </tr>
          ))}
        </tbody></table></div>
        <div className="only-narrow">{s.payments.map((pay: any) => (
          <div className={`crow ${pay.voided_at ? 'voided' : ''}`} key={pay.id}>
            <div className="l1"><span>{methodLabel(pay.method)}</span><span>{mk(pay.amount)}</span></div>
            <div className="l2">{fmtShort(pay.paid_on)} &middot; {pay.receipt_no}{pay.reference ? ` · ${pay.reference}` : ''}</div>
            {pay.voided_at && <div className="l2 owed" style={{ textDecoration: 'none' }}>Voided: {pay.void_reason}</div>}
            <div style={{ marginTop: 6 }}>{payActions(pay)}</div>
          </div>))}</div>
        {voidId && <div className="stack no-print" style={{ marginTop: 10 }}>
          <Field label="Why is this payment being voided?"><input value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
          <div className="row"><button className="btn danger" disabled={busy || !online || reason.trim().length < 3} onClick={doVoid}>Void payment</button><button className="btn secondary" onClick={() => setVoidId(null)}>Cancel</button></div>
        </div>}
        <table className="ruled" style={{ marginTop: 12 }}><tbody>
          <tr><th>Total billed</th><td className="num">{mk(s.charges)}</td></tr>
          <tr><th>Paid</th><td className="num">{mk(s.paid)}</td></tr>
          <tr className="total"><th>{s.balance < 0 ? 'Credit' : 'Balance'}</th><td className={`num ${s.balance > 0 ? 'owed' : 'paid'}`}>{mk(Math.abs(s.balance))}</td></tr>
        </tbody></table>
        <p className="muted small">Arrears from earlier terms are shown on each bill and are not counted twice in the totals.</p>
      </div>}

      <Fold title="Details and guardians" open summary={`${p.sex === 'female' ? 'Girl' : 'Boy'} · ${guardians.length} ${guardians.length === 1 ? 'guardian' : 'guardians'}`}>
        <p className="small">{p.sex === 'female' ? 'Girl' : 'Boy'}{p.date_of_birth ? `, born ${fmtDate(p.date_of_birth)}` : ''}. Admitted {fmtDate(p.admitted_on)}{p.left_on ? `. Left ${fmtDate(p.left_on)}` : ''}.</p>
        {p.notes && <p className="small">{p.notes}</p>}
        <h3>Parents and guardians</h3>
        <ul className="list">
          {guardians.map((g: any) => <li key={g.id}><div className="item"><div className="main"><div className="name">{g.name}{g.is_primary && <> <span className="badge">Main contact</span></>}{g.has_whatsapp && <> <span className="badge paid">WhatsApp</span></>}{g.messages_opt_out && <> <span className="badge owed">No messages</span></>}</div>
            <div className="muted small">{g.relationship}</div></div><a className="tel" href={`tel:${g.phone}`}>{g.phone}</a></div></li>)}
        </ul>
      </Fold>

      {att.data && <Fold title={`Attendance this ${labels.term.toLowerCase()}`} summary={att.data.days === 0 ? 'No register records yet' : `${att.data.percent}% over ${att.data.days} days`}>
        {att.data.days === 0 ? <p className="muted small">No register records yet.</p> : <>
          <p><strong className={att.data.percent !== null && att.data.percent < 90 ? 'owed' : 'paid'} style={{ fontSize: '1.2rem' }}>{att.data.percent}%</strong>{' '}
            <span className="muted small">over {att.data.days} days: {att.data.present} present, {att.data.late} late, {att.data.absent} absent, {att.data.excused} excused</span></p>
          {att.data.missed.length > 0 && <p className="small muted">Recent days away: {att.data.missed.slice(0, 8).map((m: any) => `${fmtShort(m.date)} (${m.status})`).join(', ')}</p>}
        </>}
      </Fold>}

      {canWrite && <Fold className="no-print" title="Papers" summary="Full history, report card, transfer letter">
        <div className="row">
          {(p.status === 'left' || p.status === 'transferred') && <Link className="btn secondary" to={`/pupils/${id}/letter`}>Transfer letter</Link>}
          <Link className="btn secondary" to={`/pupils/${id}/history`}>Full history</Link>
          {modules.marks && <Link className="btn secondary" to={`/report-cards?pupil_id=${id}`}>Latest report card</Link>}
        </div>
      </Fold>}

      {canFees && s && <>
        {opt.data?.items.length > 0 && <Fold className="no-print" title="Optional items this term" summary={takenItems.length ? takenItems.map((i) => `${i.name}, ${mk(i.amount)}`).join('; ') : 'None taken'}>
          {opt.data.items.map((i: any) => <label className="check" key={i.id}><input type="checkbox" checked={i.taken} disabled={busy} onChange={(e) => toggleOpt(i.id, e.target.checked)} />{i.name} ({mk(i.amount)})</label>)}
          <p className="muted small">Changes show on the bill after it is billed or regenerated.</p>
        </Fold>}

        <Fold className="no-print" title="Discounts and bursaries" summary={disc.data ? (disc.data.discounts.length === 0 ? 'None' : disc.data.discounts.map((d: any) => `${d.kind[0].toUpperCase() + d.kind.slice(1)} ${d.fixed_amount ? mk(d.fixed_amount) : `${d.percent}%`}`).join('; ')) : ''}>
          {disc.data?.discounts.length === 0 && <p className="muted small">None.</p>}
          <ul className="list">{disc.data?.discounts.map((d: any) => <li key={d.id}><div className="item"><div className="main"><div className="name">{d.kind[0].toUpperCase() + d.kind.slice(1)}: {d.fixed_amount ? mk(d.fixed_amount) : `${d.percent}% of compulsory fees`}</div>{d.note && <div className="muted small">{d.note}</div>}</div>
            <button className="btn secondary small" disabled={busy} onClick={() => delDiscount(d.id)}>Remove</button></div></li>)}</ul>
          <div className="form" style={{ marginTop: 10 }}>
            <Field label="Kind"><select value={dKind} onChange={(e) => setDKind(e.target.value)}><option value="bursary">Bursary</option><option value="sibling">Sibling</option><option value="staff">Staff child</option><option value="other">Other</option></select></Field>
            <Field label="Type"><select value={dMode} onChange={(e) => setDMode(e.target.value as any)}><option value="fixed">Fixed amount (MK)</option><option value="percent">Percent of compulsory fees</option></select></Field>
            <Field label={dMode === 'fixed' ? 'Amount (MK)' : 'Percent (1 to 100)'}><input inputMode="numeric" value={dVal} onChange={(e) => setDVal(e.target.value)} /></Field>
            <Field label="Note (optional)"><input value={dNote} onChange={(e) => setDNote(e.target.value)} /></Field>
            <button className="btn secondary" disabled={busy || !dVal} onClick={addDiscount}>Add discount</button>
          </div>
        </Fold>
      </>}

      {canWrite && <Fold className="no-print" title="Class and status" summary={`${p.class_name} ${p.stream_name} · ${STATUS_LABEL[p.status]}`}>
        <div className="form">
          <Field label="Move to another stream"><select value={move} onChange={(e) => setMove(e.target.value)}><option value="">Choose…</option>
            {streams.data?.streams.filter((x: any) => x.id !== p.stream_id).map((x: any) => <option key={x.id} value={x.id}>{x.class_name} {x.name} ({x.campus_name})</option>)}</select></Field>
          <button className="btn secondary" disabled={!move || busy} onClick={moveStream}>Move pupil</button>
        </div>
        <div className="row" style={{ marginTop: 12 }}>
          {p.status === 'active' ? <>
            <button className="btn secondary" disabled={busy} onClick={() => confirm('Mark this pupil as left?') && setStatus('left')}>Mark as left</button>
            <button className="btn secondary" disabled={busy} onClick={() => confirm('Mark this pupil as transferred to another school?') && setStatus('transferred')}>Transferred</button>
            <button className="btn secondary" disabled={busy} onClick={() => confirm('Mark this pupil as graduated?') && setStatus('graduated')}>Graduated</button>
          </> : <button className="btn secondary" disabled={busy} onClick={() => setStatus('active')}>Make active again</button>}
        </div>
        <p className="muted small">Pupil records are never deleted. Fees and history stay on file.</p>
      </Fold>}
    </div>
  );
}
