import { PoolClient } from 'pg';
import { audit } from './audit';
import { HttpError } from './util';

export type NewPayment = {
  schoolId: string; campusId: string; pupilId: string; termId: string; amount: number; method: string;
  reference?: string | null; paidOn: string; userId: string; clientId?: string | null;
};

/**
 * Records a payment with the next receipt number for the school. The school's counter row is locked (SELECT ... FOR UPDATE)
 * for the rest of the transaction, so two payments can never get the same number, even when they arrive together.
 */
export async function recordPayment(c: PoolClient, p: NewPayment): Promise<{ payment: any; replay: boolean }> {
  const school = (await c.query('SELECT receipt_prefix, receipt_counter FROM schools WHERE id=$1 FOR UPDATE', [p.schoolId])).rows[0];
  if (p.clientId) {
    const e = (await c.query('SELECT * FROM payments WHERE client_id=$1', [p.clientId])).rows[0];
    if (e) {
      if (e.pupil_id !== p.pupilId) throw new HttpError(409, 'That request id was already used for something else');
      return { payment: e, replay: true };
    }
  }
  const n = Number(school.receipt_counter) + 1;
  await c.query('UPDATE schools SET receipt_counter=$2 WHERE id=$1', [p.schoolId, n]);
  const receiptNo = `${school.receipt_prefix}-${String(n).padStart(6, '0')}`;
  const payment = (await c.query(
    `INSERT INTO payments(school_id, campus_id, pupil_id, term_id, amount, method, reference, paid_on, receipt_no, recorded_by, client_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
    [p.schoolId, p.campusId, p.pupilId, p.termId, p.amount, p.method, p.reference || null, p.paidOn, receiptNo, p.userId, p.clientId ?? null])).rows[0];
  await audit(c, p.schoolId, p.userId, 'payment.create', 'payment', payment.id, null,
    { receipt_no: receiptNo, amount: p.amount, method: p.method, reference: p.reference || null, paid_on: p.paidOn, pupil_id: p.pupilId, term_id: p.termId });
  return { payment, replay: false };
}

/** Voided payments are kept (struck through) but no longer count towards any balance. */
export async function voidPayment(c: PoolClient, o: { schoolId: string; paymentId: string; campusId: string | null; reason: string; userId: string }) {
  const cur = (await c.query(`SELECT * FROM payments WHERE id=$1 AND school_id=$2
     AND ($3::uuid IS NULL OR campus_id=$3 OR pupil_id IN (SELECT id FROM pupils WHERE campus_id=$3)) FOR UPDATE`, [o.paymentId, o.schoolId, o.campusId])).rows[0];
  if (!cur) throw new HttpError(404, 'Payment not found');
  if (cur.voided_at) throw new HttpError(409, 'This payment is already voided');
  const row = (await c.query('UPDATE payments SET voided_at=now(), voided_by=$2, void_reason=$3 WHERE id=$1 RETURNING *', [o.paymentId, o.userId, o.reason])).rows[0];
  await audit(c, o.schoolId, o.userId, 'payment.void', 'payment', o.paymentId,
    { amount: cur.amount, receipt_no: cur.receipt_no, voided: false }, { voided: true, reason: o.reason });
  return row;
}
