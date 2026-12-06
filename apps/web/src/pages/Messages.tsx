import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, uuid } from '../api';
import { useAuth } from '../auth';
import { Banner, Empty, Field, Loading, Tabs, useAction, useLoad, useTab } from '../ui';
import { fmtShort, fullName } from '../format';
import { useConnection } from '../offline';

type Tab = 'send' | 'outbox' | 'templates';
type Kind = 'fee_reminder' | 'results_ready' | 'general_notice';
const KIND_LABEL: Record<Kind, string> = { fee_reminder: 'Fee reminders', results_ready: 'Results ready', general_notice: 'General notice' };
const STATUS_CLASS: Record<string, string> = { sent: 'paid', failed: 'owed', skipped: 'warn', queued: '', sending: '' };
const STATUS_LABEL: Record<string, string> = { sent: 'Sent', failed: 'Failed', skipped: 'Not sent', queued: 'Waiting', sending: 'Sending' };
const tambala = (n: number) => `MK ${(n / 100).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;

export default function Messages() {
  const { user } = useAuth();
  const [tab, setTab] = useTab<Tab>(['send', 'outbox', 'templates'], 'send');
  return (
    <div>
      <h1>Messages</h1>
      <p className="muted">Messages to parents by WhatsApp or SMS. {user!.role === 'bursar' ? 'You can send fee reminders.' : ''}</p>
      <Tabs tabs={[['send', 'Send'], ['outbox', 'Outbox'], ['templates', 'Templates']]} value={tab} onChange={setTab} />
      {tab === 'send' && <SendTab />}
      {tab === 'outbox' && <OutboxTab />}
      {tab === 'templates' && <TemplatesTab />}
    </div>
  );
}

// ---------------------------------------------------------------- send
function SendTab() {
  const { user, labels } = useAuth();
  const [sp] = useSearchParams();
  const kinds: Kind[] = user!.role === 'bursar' ? ['fee_reminder'] : ['fee_reminder', 'results_ready', 'general_notice'];
  const [kind, setKind] = useState<Kind>('fee_reminder');
  const [campus, setCampus] = useState(sp.get('campus_id') ?? '');
  const [cls, setCls] = useState(sp.get('class_id') ?? '');
  const [stream, setStream] = useState(sp.get('stream_id') ?? '');
  const [min, setMin] = useState(sp.get('min') ?? '');
  const [termId, setTermId] = useState('');
  const [notice, setNotice] = useState('');
  const [all, setAll] = useState(false);
  const campuses = useLoad('/campuses');
  const classes = useLoad('/classes');
  const streams = useLoad(`/streams${campus ? `?campus_id=${campus}` : ''}`);
  const terms = useLoad('/terms');
  const [preview, setPreview] = useState<any>(null);
  const [links, setLinks] = useState<any>(null);
  const [sent, setSent] = useState<any>(null);
  const [batch, setBatch] = useState(uuid());
  const { busy, error, run, setError } = useAction();
  const online = useConnection();
  const body = useMemo(() => ({
    kind, campus_id: campus || undefined, class_id: cls || undefined, stream_id: stream || undefined,
    min_balance: kind === 'fee_reminder' && Number(min) > 0 ? Number(min) : undefined, term_id: kind === 'results_ready' ? termId || undefined : undefined,
    notice: kind === 'general_notice' ? notice : undefined, include_all_guardians: all,
  }), [kind, campus, cls, stream, min, termId, notice, all]);
  useEffect(() => { setPreview(null); setLinks(null); setSent(null); setError(''); setBatch(uuid()); }, [body, setError]);
  const streamList = streams.data?.streams.filter((s: any) => !cls || s.class_id === cls) ?? [];
  const needStream = kind === 'results_ready';
  const canPreview = (!needStream || !!stream) && (kind !== 'general_notice' || notice.trim().length >= 3);
  const doPreview = () => run(async () => setPreview(await api('/messages/preview', { body })));
  const doSend = () => run(async () => { const r = await api('/messages/send', { body: { ...body, batch_id: batch } }); setSent(r); setPreview(null); });
  const doLinks = () => run(async () => setLinks(await api('/messages/wa-links', { body })));
  return (
    <div className="stack">
      <div className="card stack">
        <div className="row" role="group" aria-label="What to send">
          {kinds.map((k) => <button key={k} type="button" className={`btn ${kind === k ? '' : 'secondary'}`} aria-pressed={kind === k} onClick={() => setKind(k)}>{KIND_LABEL[k]}</button>)}
        </div>
        <p className="muted small">{kind === 'fee_reminder' ? 'To the parents of pupils who owe fees.' : kind === 'results_ready' ? 'Each parent gets the pupil\'s average and position. Pupils whose report card is held for fees get no message.' : 'One message to the parents of a campus, class or stream.'}</p>
        <div className="form">
          {user!.role === 'owner' && <Field label="Campus"><select value={campus} onChange={(e) => { setCampus(e.target.value); setStream(''); }}><option value="">All campuses</option>{campuses.data?.campuses.map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>}
          {!needStream && <Field label={labels.class}><select value={cls} onChange={(e) => { setCls(e.target.value); setStream(''); }}><option value="">All</option>{classes.data?.classes.map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>}
          <Field label={needStream ? `${labels.class} and stream` : 'Stream'}><select value={stream} onChange={(e) => setStream(e.target.value)}><option value="">{needStream ? 'Choose…' : 'All'}</option>
            {streamList.map((s: any) => <option key={s.id} value={s.id}>{s.class_name} {s.name}{user!.role === 'owner' && !campus ? ` (${s.campus_name})` : ''}</option>)}</select></Field>
          {kind === 'fee_reminder' && <Field label="Owes at least (MK)"><input inputMode="numeric" value={min} onChange={(e) => setMin(e.target.value.replace(/[^0-9]/g, ''))} placeholder="Any amount" /></Field>}
          {kind === 'results_ready' && <Field label={labels.term}><select value={termId} onChange={(e) => setTermId(e.target.value)}><option value="">Current</option>{terms.data?.terms.map((t: any) => <option key={t.id} value={t.id}>{labels.term} {t.number}, {t.year_name}</option>)}</select></Field>}
          {kind === 'general_notice' && <Field label={`Notice (${notice.length}/300)`} className="full"><textarea maxLength={300} value={notice} onChange={(e) => setNotice(e.target.value)} placeholder="School closes on Friday 12 December. Pupils return on 5 January." /></Field>}
        </div>
        <label className="check"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /><span>Send to every guardian, not only the main contact</span></label>
        <Banner>{error}</Banner>
        <div><button className="btn" disabled={busy || !canPreview} onClick={doPreview}>{busy && !preview ? 'Working…' : 'Preview'}</button>
          {!canPreview && <span className="muted small"> {needStream && !stream ? 'Choose a class first.' : 'Write the notice first.'}</span>}</div>
      </div>

      {sent && <div className="card stack"><Banner kind="ok">{sent.queued} {sent.queued === 1 ? 'message is' : 'messages are'} in the outbox{sent.already_queued ? ` (${sent.already_queued} were already there)` : ''}. They go out within a minute, and wait until 6:00 if it is the quiet time at night.</Banner>
        <div><Link className="btn" to="/messages?tab=outbox">See the outbox</Link></div></div>}

      {preview && <div className="card stack" aria-live="polite">
        <h2>Check before sending</h2>
        {preview.messages === 0 ? <Empty>Nobody to send to{preview.held ? ` (${preview.held} held for fees)` : ''}{preview.opted_out ? ` (${preview.opted_out} asked for no messages)` : ''}.</Empty> : <>
          <div className="grid">
            <div className="stat"><div className="label">Messages</div><div className="value">{preview.messages}</div></div>
            <div className="stat"><div className="label">Pupils</div><div className="value">{preview.pupils}</div></div>
            <div className="stat"><div className="label">By WhatsApp / SMS</div><div className="value">{preview.by_channel.whatsapp} / {preview.by_channel.sms}</div></div>
            <div className="stat"><div className="label">Estimated cost</div><div className="value">{tambala(preview.est_cost_tambala)}</div></div>
          </div>
          <p className="small">{preview.billing_mode === 'credits'
            ? <>Uses <strong>{preview.credits_needed}</strong> message credits. You have <strong>{preview.credits_balance}</strong> left.</>
            : 'Included in your package: no credits are used.'}</p>
          {!preview.enough && <Banner kind="warn">Not enough message credit for all of these. The ones that do not fit are not sent and show as "Not sent" in the outbox. Ask Centalis to top up.</Banner>}
          {(preview.opted_out > 0 || preview.held > 0 || preview.no_guardian > 0) && <p className="muted small">Left out: {[preview.opted_out && `${preview.opted_out} asked for no messages`, preview.held && `${preview.held} held for fees`, preview.no_guardian && `${preview.no_guardian} with no guardian number`].filter(Boolean).join(', ')}.</p>}
          <div><div className="muted small" style={{ marginBottom: 4 }}>Examples</div>
            {preview.sample.map((s: any, i: number) => <div className="bubble" key={i}><div className="muted small">To {s.guardian} by {s.channel === 'whatsapp' ? 'WhatsApp' : 'SMS'}{s.channel === 'sms' ? `, ${s.segments} SMS` : ''}</div>{s.body}</div>)}</div>
          <div className="sticky-save">
            <button className="btn" disabled={busy || !online} onClick={doSend}>{busy ? 'Sending…' : `Send ${preview.messages} ${preview.messages === 1 ? 'message' : 'messages'}`}</button>
            <button className="btn secondary" disabled={busy} onClick={doLinks}>Send by WhatsApp myself (free)</button>
          </div></>}
      </div>}

      {links && <WaList data={links} />}
    </div>
  );
}

/** The free fallback: a tap on each link opens WhatsApp with the text ready; nothing is queued or charged. */
function WaList({ data }: { data: any }) {
  const [done, setDone] = useState<Set<string>>(new Set());
  const { data: pupils } = useLoad('/pupils?limit=200');
  const name = (id: string) => { const p = pupils?.pupils.find((x: any) => x.id === id); return p ? fullName(p) : ''; };
  return (
    <div className="card stack">
      <h2>Send from your own WhatsApp</h2>
      <p className="muted small">Tap Open for each parent. WhatsApp opens with the message ready; press send there. This list is not saved as sent and costs nothing. {data.opted_out ? `${data.opted_out} left out (no messages).` : ''}</p>
      {data.links.length === 0 && <Empty>No one on the list.</Empty>}
      {data.links.map((l: any, i: number) => (
        <div className="crow" key={i}>
          <div className="l1"><span>{l.guardian}{name(l.pupil_id) && <span className="muted small"> &middot; {name(l.pupil_id)}</span>}</span>
            <a className={`btn small ${done.has(l.url) ? 'secondary' : ''}`} href={l.url} target="_blank" rel="noopener noreferrer" onClick={() => setDone(new Set(done).add(l.url))}>{done.has(l.url) ? 'Opened' : 'Open'}</a></div>
          <div className="l2">{l.phone}</div>
        </div>))}
    </div>
  );
}

// ---------------------------------------------------------------- outbox
function OutboxTab() {
  const [sp, setSp] = useSearchParams();
  const [status, setStatus] = useState(sp.get('status') ?? '');
  const [channel, setChannel] = useState('');
  const [limit, setLimit] = useState(50);
  const qs = new URLSearchParams({ limit: String(limit) });
  if (status) qs.set('status', status);
  if (channel) qs.set('channel', channel);
  const d = useLoad(`/messages?${qs}`);
  const { busy, error, run } = useAction();
  useEffect(() => { const t = setInterval(() => d.reload(), 20000); return () => clearInterval(t); }, [d.reload]); // eslint-disable-line react-hooks/exhaustive-deps
  const counts = d.data?.counts ?? {};
  const retry = (id: string) => run(async () => { await api(`/messages/${id}/retry`, { body: {} }); d.reload(); });
  const retryAll = () => run(async () => { await api('/messages/retry-failed', { body: {} }); d.reload(); });
  const pick = (s: string) => { setStatus(s); const n = new URLSearchParams(sp); if (s) n.set('status', s); else n.delete('status'); setSp(n, { replace: true }); };
  return (
    <div className="stack">
      <div className="card stack">
        <div className="row">{['', 'queued', 'sent', 'failed', 'skipped'].map((s) => (
          <button key={s} className={`chip ${status === s ? 'on' : ''}`} aria-pressed={status === s} onClick={() => pick(s)}>{s ? STATUS_LABEL[s] : 'All'}{s && counts[s] ? ` (${counts[s]})` : ''}</button>))}</div>
        <div className="form">
          <Field label="Channel"><select value={channel} onChange={(e) => setChannel(e.target.value)}><option value="">WhatsApp and SMS</option><option value="whatsapp">WhatsApp</option><option value="sms">SMS</option></select></Field>
          {counts.failed > 0 && <button className="btn secondary" disabled={busy} onClick={retryAll}>Retry all {counts.failed} failed</button>}
          <button className="btn secondary" onClick={d.reload}>Refresh</button>
        </div>
        <Banner>{error}</Banner>
      </div>
      <div className="card">
        {d.loading && !d.data ? <Loading /> : d.data?.messages.length === 0 ? <Empty>Nothing here yet.</Empty> : <>
          {d.data?.messages.map((m: any) => (
            <div className="crow" key={m.id}>
              <div className="l1"><span>{m.first_name ? <Link to={`/pupils/${m.pupil_id}`}>{m.first_name} {m.last_name}</Link> : 'Message'}</span>
                <span className={`badge ${STATUS_CLASS[m.status]}`}>{STATUS_LABEL[m.status]}</span></div>
              <div className="l2">{m.channel === 'whatsapp' ? 'WhatsApp' : `SMS, ${m.segments} part${m.segments === 1 ? '' : 's'}`} &middot; to {m.to_phone} &middot; {fmtShort(m.created_at)}{m.provider ? ` · via ${m.provider}` : ''}{m.cost_tambala ? ` · ${tambala(m.cost_tambala)}` : ''}</div>
              <div className="small">{m.body}</div>
              {m.error && <div className="l2 owed">{m.error}{m.attempts ? ` (try ${m.attempts})` : ''}</div>}
              {(m.status === 'failed' || m.status === 'skipped') && <button className="btn secondary small" style={{ marginTop: 6 }} disabled={busy} onClick={() => retry(m.id)}>Send again</button>}
            </div>))}
          {d.data?.messages.length === limit && <div className="row" style={{ justifyContent: 'center', marginTop: 10 }}><button className="btn secondary small" onClick={() => setLimit(limit + 50)}>Show more</button></div>}
        </>}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- templates
function TemplateEditor({ t, placeholders, canEdit, onSaved }: { t: any; placeholders: any[]; canEdit: boolean; onSaved: () => void }) {
  const [body, setBody] = useState(t.body);
  const [wa, setWa] = useState(t.whatsapp_template ?? '');
  const [prev, setPrev] = useState<any>(null);
  const { busy, error, run } = useAction();
  const [ok, setOk] = useState('');
  useEffect(() => { setBody(t.body); setWa(t.whatsapp_template ?? ''); }, [t.body, t.whatsapp_template]);
  useEffect(() => {
    const h = setTimeout(() => { api('/messages/templates/preview', { body: { body } }).then(setPrev).catch(() => setPrev(null)); }, 250);
    return () => clearTimeout(h);
  }, [body]);
  const changed = body !== t.body || wa !== (t.whatsapp_template ?? '');
  const save = () => run(async () => { await api(`/messages/templates/${t.key}`, { method: 'PUT', body: { body, whatsapp_template: wa || undefined } }); setOk('Saved.'); onSaved(); });
  const reset = () => run(async () => { await api(`/messages/templates/${t.key}`, { method: 'DELETE', body: {} }); setOk('Back to the standard text.'); onSaved(); });
  const bad = prev?.unknown?.length;
  return (
    <details className="card fold" open={t.key === 'fee_reminder'}>
      <summary><span className="fold-title">{t.label}</span><span className="muted small fold-sum">{t.is_default ? 'Standard text' : 'Your own text'}</span></summary>
      <div className="fold-body stack">
        <Banner>{error}</Banner><Banner kind="ok">{ok}</Banner>
        <Field label="Message text"><textarea rows={4} value={body} disabled={!canEdit} onChange={(e) => { setBody(e.target.value); setOk(''); }} /></Field>
        {canEdit && <div className="row" aria-label="Insert a placeholder">{placeholders.map((p) => <button key={p.name} type="button" className="chip" title={p.help} onClick={() => setBody(`${body}{${p.name}}`)}>{`{${p.name}}`}</button>)}</div>}
        <div className="bubble" aria-live="polite">{prev ? prev.text : '…'}</div>
        {prev && <p className={`small ${bad ? 'owed' : 'muted'}`}>{bad ? `Unknown placeholder: ${prev.unknown.map((u: string) => `{${u}}`).join(', ')}. ` : ''}Preview with example values: {prev.text.length} characters, {prev.sms.segments} SMS{prev.sms.encoding === 'unicode' ? ' (has special characters, so SMS parts are shorter: 70 and 67)' : ' (160, then 153 per part)'}. By WhatsApp this is one message.</p>}
        <Field label="WhatsApp template name (only if you use the WhatsApp Cloud API; the name Meta approved)"><input value={wa} disabled={!canEdit} onChange={(e) => setWa(e.target.value.toLowerCase())} placeholder="fee_reminder_v1" /></Field>
        {canEdit && <div className="row"><button className="btn" disabled={busy || !changed || !!bad} onClick={save}>Save</button>
          {!t.is_default && <button className="btn secondary" disabled={busy} onClick={reset}>Use the standard text</button>}</div>}
      </div>
    </details>
  );
}
function TemplatesTab() {
  const { user } = useAuth();
  const { data, reload, loading } = useLoad('/messages/templates');
  const canEdit = user!.role === 'owner' || user!.role === 'head';
  if (loading && !data) return <Loading />;
  return (
    <div className="stack">
      <p className="muted small">The words parents get, in English. Short messages cost less: one SMS is 160 characters. {canEdit ? '' : 'The head teacher or owner can change them.'}</p>
      {data?.templates.map((t: any) => <TemplateEditor key={t.key} t={t} placeholders={data.placeholders} canEdit={canEdit} onSaved={reload} />)}
    </div>
  );
}
