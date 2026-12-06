import { useEffect, useState } from 'react';
import { api } from '../api';
import { Banner, Loading, useAction, useLoad } from '../ui';
import { fmtShort } from '../format';

const HOURS = Array.from({ length: 24 }, (_, h) => h);
const hh = (h: number) => `${String(h).padStart(2, '0')}:00`;
const tambala = (n: number) => `MK ${(n / 100).toLocaleString('en-US', { maximumFractionDigits: 2 })}`;

/** Settings -> Messages (owner): which channels are set up, who pays, the credit balance, quiet hours, and the automatic messages. */
export default function MessagesSettingsTab() {
  const s = useLoad('/messages/settings');
  const credits = useLoad('/messages/credits');
  const [f, setF] = useState({ billing_mode: 'included', send_receipts: true, send_absence_alerts: false, quiet_start: 20, quiet_end: 6 });
  const { busy, error, run } = useAction();
  const [ok, setOk] = useState('');
  useEffect(() => { if (s.data) setF(s.data.settings); }, [s.data]);
  if (!s.data || !credits.data) return <Loading />;
  const ch = s.data.channels;
  const save = () => run(async () => { await api('/messages/settings', { method: 'PATCH', body: f }); setOk('Saved.'); s.reload(); credits.reload(); });
  const quietOff = f.quiet_start === f.quiet_end;
  return (
    <div className="stack">
      <div className="card stack">
        <h2>Channels</h2>
        {(['whatsapp', 'sms'] as const).map((k) => (
          <div className="crow" key={k}><div className="l1"><span>{ch[k].label}</span><span className={`badge ${ch[k].live ? 'paid' : ch[k].configured ? 'warn' : 'owed'}`}>{ch[k].live ? 'Live' : ch[k].configured ? 'Test mode' : 'Not set up'}</span></div></div>))}
        <p className="muted small">Centalis sets up the sending service. Until then messages are only written to the outbox (test mode) and nothing reaches a phone. A parent with WhatsApp gets WhatsApp when it is set up, everyone else gets SMS. Estimated cost per message: SMS {tambala(s.data.rates.smsPerSegment)} per part, WhatsApp {tambala(s.data.rates.whatsappPerMessage)}.</p>
      </div>
      <div className="card stack">
        <h2>Who pays for messages</h2>
        <Banner>{error}</Banner><Banner kind="ok">{ok}</Banner>
        <label className="check"><input type="radio" name="bill" checked={f.billing_mode === 'included'} onChange={() => setF({ ...f, billing_mode: 'included' })} /><span><strong>Included in the package</strong><br /><span className="muted small">Centalis pays. Nothing is deducted; the cost is only recorded.</span></span></label>
        <label className="check"><input type="radio" name="bill" checked={f.billing_mode === 'credits'} onChange={() => setF({ ...f, billing_mode: 'credits' })} /><span><strong>The school buys message credits</strong><br /><span className="muted small">One credit per SMS part or WhatsApp message. When credits run out, messages are not sent.</span></span></label>
        <div className="stat"><div className="label">Message credits left</div><div className="value">{credits.data.balance.toLocaleString('en-US')}</div>
          <div className="muted small">{credits.data.used.toLocaleString('en-US')} used so far. To buy more, ask Centalis; they add credits for you.</div></div>
        {credits.data.history.length > 0 && <div><div className="muted small">Top-ups</div>{credits.data.history.map((h: any) => <div className="crow" key={h.id}><div className="l1"><span>{h.amount > 0 ? '+' : ''}{h.amount}</span><span className="muted small">{fmtShort(h.created_at)}</span></div>{h.note && <div className="l2">{h.note}</div>}</div>)}</div>}
      </div>
      <div className="card stack">
        <h2>Automatic messages</h2>
        <label className="check"><input type="checkbox" checked={f.send_receipts} onChange={(e) => setF({ ...f, send_receipts: e.target.checked })} /><span><strong>Send a receipt when a payment is recorded</strong><br /><span className="muted small">To the main contact, after the payment is saved.</span></span></label>
        <label className="check"><input type="checkbox" checked={f.send_absence_alerts} onChange={(e) => setF({ ...f, send_absence_alerts: e.target.checked })} /><span><strong>Tell parents when a pupil is marked absent</strong><br /><span className="muted small">Off by default. Once per pupil per day, only for "absent" (not late or excused).</span></span></label>
      </div>
      <div className="card stack">
        <h2>Quiet hours</h2>
        <div className="form">
          <label className="field"><span>No sending from</span><select value={f.quiet_start} onChange={(e) => setF({ ...f, quiet_start: Number(e.target.value) })}>{HOURS.map((h) => <option key={h} value={h}>{hh(h)}</option>)}</select></label>
          <label className="field"><span>until</span><select value={f.quiet_end} onChange={(e) => setF({ ...f, quiet_end: Number(e.target.value) })}>{HOURS.map((h) => <option key={h} value={h}>{hh(h)}</option>)}</select></label>
        </div>
        <p className="muted small">{quietOff ? 'Messages are sent at any hour.' : `Messages written between ${hh(f.quiet_start)} and ${hh(f.quiet_end)} wait and go out afterwards.`} Time in Malawi.</p>
      </div>
      <div><button className="btn" disabled={busy} onClick={save}>Save</button></div>
    </div>
  );
}
