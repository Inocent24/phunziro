import { FormEvent, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, uuid } from '../api';
import { Banner, Field, useAction } from '../ui';
import { useConnection } from '../offline';
import { METHODS, methodLabel, mk, todayLocal } from '../format';

/** Record one payment. A fresh request id per form means a double tap never records the money twice. */
export default function PayForm({ pupilId, reference, onDone }: { pupilId: string; reference: string; onDone: () => void }) {
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState('cash');
  const [ref, setRef] = useState('');
  const [paidOn, setPaidOn] = useState(todayLocal());
  const [clientId, setClientId] = useState(uuid());
  const [saved, setSaved] = useState<any>(null);
  const { busy, error, run } = useAction();
  const online = useConnection();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const n = Number(amount.replace(/,/g, ''));
    const r = await run(() => api(`/pupils/${pupilId}/payments`, { body: { amount: n, method, reference: ref, paid_on: paidOn, client_id: clientId } }));
    if (r) { setSaved(r.payment); setAmount(''); setRef(''); setClientId(uuid()); onDone(); }
  };
  return (
    <form className="stack" onSubmit={submit}>
      <Banner>{error}</Banner>
      {saved && <Banner kind="ok">Saved {mk(saved.amount)}. Receipt {saved.receipt_no}. <Link to={`/receipts/${saved.id}`}>Open receipt</Link></Banner>}
      <div className="form">
        <Field label="Amount (MK)"><input inputMode="numeric" pattern="[0-9,]+" required value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="45000" /></Field>
        <Field label="Paid by"><select value={method} onChange={(e) => setMethod(e.target.value)}>{METHODS.map((m) => <option key={m} value={m}>{methodLabel(m)}</option>)}</select></Field>
        {method !== 'cash' && <Field label={method === 'bank' ? 'Bank slip or transfer number' : 'Transaction ID from the SMS'}><input required value={ref} onChange={(e) => setRef(e.target.value)} /></Field>}
        <Field label="Date paid"><input type="date" required max={todayLocal()} value={paidOn} onChange={(e) => setPaidOn(e.target.value)} /></Field>
      </div>
      <p className="muted small">Parents pay with the admission number <strong>{reference}</strong> as the reference on Airtel Money or TNM Mpamba.</p>
      <button className="btn" disabled={busy || !online} aria-describedby={online ? undefined : 'pay-offline'}>{busy ? 'Saving…' : online ? 'Record payment' : 'Needs a connection'}</button>
      {!online && <p id="pay-offline" className="muted small">Payments cannot be saved on the phone. Connect to the internet, then record this payment.</p>}
    </form>
  );
}
