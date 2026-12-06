import { Request, Router } from 'express';
import { z } from 'zod';
import { pool } from '../db';
import { audit } from '../audit';
import { campusScope, requireModule, requireRole } from '../auth';
import { HttpError, todayStr } from '../util';
import { config } from '../config';
import { dateStr, emptyToUndef, money, optText, tx, uuid } from '../http';
import { loadPupil } from '../pupils';
import { billTerm, regenerateBill } from '../billing';
import { recordPayment, voidPayment } from '../payments';
import { queueReceipt } from '../messages/service';
import { instalmentsDue } from '../messages/instalments';

const METHODS = ['cash', 'bank', 'airtel_money', 'tnm_mpamba'] as const;
const finance = [requireRole('owner', 'head', 'bursar'), requireModule('fees')];

async function currentTermId(schoolId: string): Promise<string> {
  const t = (await pool.query('SELECT id FROM terms WHERE school_id=$1 AND is_current', [schoolId])).rows[0];
  if (!t) throw new HttpError(409, 'No current term is set. Ask the owner to set one in Settings.');
  return t.id;
}
async function termIdFrom(req: Request, given?: string | null) {
  const id = given ?? (await currentTermId(req.user!.school_id));
  const ok = (await pool.query('SELECT 1 FROM terms WHERE id=$1 AND school_id=$2', [id, req.user!.school_id])).rowCount;
  if (!ok) throw new HttpError(404, 'Term not found');
  return id;
}

export async function pupilStatement(req: Request, pupilId: string) {
  const pupil = await loadPupil(req, pupilId);
  const bal = (await pool.query('SELECT charges, paid FROM pupil_balances WHERE pupil_id=$1', [pupilId])).rows[0];
  const bills = (await pool.query(
    `SELECT b.id, b.term_id, b.total, b.created_at, t.number AS term_number, y.name AS year_name, t.start_date,
       (SELECT COALESCE(SUM(amount),0)::bigint FROM payments p WHERE p.pupil_id=b.pupil_id AND p.term_id=b.term_id AND p.voided_at IS NULL) AS paid_in_term
     FROM bills b JOIN terms t ON t.id=b.term_id JOIN academic_years y ON y.id=t.academic_year_id
     WHERE b.pupil_id=$1 ORDER BY t.start_date`, [pupilId])).rows;
  for (const b of bills) {
    b.lines = (await pool.query('SELECT kind, description, amount FROM bill_lines WHERE bill_id=$1 ORDER BY sort', [b.id])).rows;
  }
  const payments = (await pool.query(
    `SELECT p.id, p.amount, p.method, p.reference, p.paid_on, p.receipt_no, p.term_id, p.voided_at, p.void_reason, u.full_name AS recorded_by_name
     FROM payments p LEFT JOIN users u ON u.id=p.recorded_by WHERE p.pupil_id=$1 ORDER BY p.paid_on DESC, p.created_at DESC`, [pupilId])).rows;
  return {
    pupil, payment_reference: pupil.admission_no, charges: bal.charges, paid: bal.paid, balance: bal.charges - bal.paid, bills, payments,
  };
}

/** Owner edits any item. Head and bursar edit only items of their own campus; all-campus items are read-only for them. */
function assertItemEditable(req: Request, item: { campus_id: string | null }) {
  if (req.user!.role !== 'owner' && item.campus_id !== req.user!.campus_id) {
    throw new HttpError(403, item.campus_id ? 'That fee belongs to another campus' : 'Only the owner can change fees that apply to all campuses');
  }
}
/** The same item name must not be billed twice to a pupil: an all-campus item and a campus item of the same name cannot both exist. */
async function rejectOverlap(termId: string, classId: string, name: string, campusId: string | null, exceptId: string | null) {
  const r = await pool.query(
    `SELECT 1 FROM fee_items WHERE term_id=$1 AND class_id=$2 AND lower(name)=lower($3) AND ($4::uuid IS NULL OR id<>$4)
       AND ($5::uuid IS NULL OR campus_id IS NULL OR campus_id=$5)`, [termId, classId, name, exceptId, campusId]);
  if (r.rowCount) throw new HttpError(409, `${name} is already in this class's fees for this term`);
}

export function feeRoutes() {
  const r = Router();

  // ---- fee structure ----
  r.get('/fee-items', ...finance, async (req, res) => {
    const q = z.object({ term_id: z.preprocess(emptyToUndef, uuid.optional()), class_id: z.preprocess(emptyToUndef, uuid.optional()) }).parse(req.query);
    const termId = await termIdFrom(req, q.term_id);
    const rows = (await pool.query(
      `SELECT f.id, f.term_id, f.class_id, c.name AS class_name, f.campus_id, cp.name AS campus_name, f.name, f.amount, f.optional
       FROM fee_items f JOIN classes c ON c.id=f.class_id LEFT JOIN campuses cp ON cp.id=f.campus_id
       WHERE f.school_id=$1 AND f.term_id=$2 AND ($3::uuid IS NULL OR f.class_id=$3) AND ($4::uuid IS NULL OR f.campus_id IS NULL OR f.campus_id=$4)
       ORDER BY c.sort_order, f.optional, f.amount DESC, f.name`,
      [req.user!.school_id, termId, q.class_id ?? null, campusScope(req)])).rows;
    res.json({ term_id: termId, fee_items: rows });
  });
  const itemBody = z.object({
    term_id: uuid.optional(), class_id: uuid, campus_id: uuid.nullable().optional(), name: z.string().trim().min(2).max(60), amount: money(0), optional: z.boolean().default(false),
  });
  r.post('/fee-items', ...finance, async (req, res) => {
    const b = itemBody.parse(req.body);
    const termId = await termIdFrom(req, b.term_id);
    const k = (await pool.query('SELECT 1 FROM classes WHERE id=$1 AND school_id=$2', [b.class_id, req.user!.school_id])).rowCount;
    if (!k) throw new HttpError(400, 'Class not found');
    const campusId = b.campus_id ?? null;
    if (req.user!.role !== 'owner' && campusId !== req.user!.campus_id) throw new HttpError(403, 'You can only set fees for your own campus');
    if (campusId && !(await pool.query('SELECT 1 FROM campuses WHERE id=$1 AND school_id=$2', [campusId, req.user!.school_id])).rowCount) throw new HttpError(400, 'Campus not found');
    await rejectOverlap(termId, b.class_id, b.name, campusId, null);
    let row;
    try {
      row = (await pool.query('INSERT INTO fee_items(school_id, term_id, class_id, campus_id, name, amount, optional) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *',
        [req.user!.school_id, termId, b.class_id, campusId, b.name, b.amount, b.optional])).rows[0];
    } catch (e: any) {
      if (e?.code === '23505') throw new HttpError(409, `${b.name} is already in this class's fees for this term`);
      throw e;
    }
    await audit(pool, req.user!.school_id, req.user!.id, 'fee_item.create', 'fee_item', row.id, null, row);
    res.status(201).json({ fee_item: row });
  });
  r.patch('/fee-items/:id', ...finance, async (req, res) => {
    const id = uuid.parse(req.params.id);
    const b = z.object({ name: itemBody.shape.name, amount: money(0), optional: z.boolean() }).partial().parse(req.body);
    const cur = (await pool.query('SELECT * FROM fee_items WHERE id=$1 AND school_id=$2', [id, req.user!.school_id])).rows[0];
    if (!cur) throw new HttpError(404, 'Fee item not found');
    assertItemEditable(req, cur);
    const m = { ...cur, ...b };
    await rejectOverlap(cur.term_id, cur.class_id, m.name, cur.campus_id, id);
    let row;
    try {
      row = (await pool.query('UPDATE fee_items SET name=$2, amount=$3, optional=$4 WHERE id=$1 RETURNING *', [id, m.name, m.amount, m.optional])).rows[0];
    } catch (e: any) {
      if (e?.code === '23505') throw new HttpError(409, 'That item name is already used for this class and term');
      throw e;
    }
    await audit(pool, req.user!.school_id, req.user!.id, 'fee_item.update', 'fee_item', id, cur, row);
    res.json({ fee_item: row });
  });
  r.delete('/fee-items/:id', ...finance, async (req, res) => {
    const id = uuid.parse(req.params.id);
    const found = (await pool.query('SELECT * FROM fee_items WHERE id=$1 AND school_id=$2', [id, req.user!.school_id])).rows[0];
    if (!found) throw new HttpError(404, 'Fee item not found');
    assertItemEditable(req, found);
    const cur = (await pool.query('DELETE FROM fee_items WHERE id=$1 RETURNING *', [id])).rows[0];
    await audit(pool, req.user!.school_id, req.user!.id, 'fee_item.delete', 'fee_item', id, cur, null);
    res.json({ ok: true });
  });

  // ---- optional items + discounts per pupil ----
  r.get('/pupils/:id/optional-items', ...finance, async (req, res) => {
    const id = uuid.parse(req.params.id);
    const pupil = await loadPupil(req, id);
    const q = z.object({ term_id: z.preprocess(emptyToUndef, uuid.optional()) }).parse(req.query);
    const termId = await termIdFrom(req, q.term_id);
    const rows = (await pool.query(
      `SELECT f.id, f.name, f.amount, EXISTS (SELECT 1 FROM pupil_fee_items x WHERE x.fee_item_id=f.id AND x.pupil_id=$1) AS taken
       FROM fee_items f WHERE f.term_id=$2 AND f.class_id=$3 AND f.optional AND (f.campus_id IS NULL OR f.campus_id=$4) ORDER BY f.name`, [id, termId, pupil.class_id, pupil.campus_id])).rows;
    res.json({ term_id: termId, items: rows });
  });
  r.put('/pupils/:id/optional-items', ...finance, async (req, res) => {
    const id = uuid.parse(req.params.id);
    const b = z.object({ term_id: uuid.optional(), fee_item_ids: z.array(uuid).max(50) }).parse(req.body);
    const pupil = await loadPupil(req, id);
    const termId = await termIdFrom(req, b.term_id);
    await tx(async (c) => {
      const valid = (await c.query('SELECT id FROM fee_items WHERE term_id=$1 AND class_id=$2 AND optional AND (campus_id IS NULL OR campus_id=$4) AND id = ANY($3::uuid[])', [termId, pupil.class_id, b.fee_item_ids, pupil.campus_id])).rows.map((x) => x.id);
      if (valid.length !== new Set(b.fee_item_ids).size) throw new HttpError(400, 'One of those items is not an optional item for this pupil\'s class and term');
      const before = (await c.query('SELECT fee_item_id FROM pupil_fee_items WHERE pupil_id=$1 AND fee_item_id IN (SELECT id FROM fee_items WHERE term_id=$2)', [id, termId])).rows.map((x) => x.fee_item_id);
      await c.query('DELETE FROM pupil_fee_items WHERE pupil_id=$1 AND fee_item_id IN (SELECT id FROM fee_items WHERE term_id=$2)', [id, termId]);
      for (const f of valid) await c.query('INSERT INTO pupil_fee_items(pupil_id, fee_item_id) VALUES ($1,$2)', [id, f]);
      await audit(c, req.user!.school_id, req.user!.id, 'pupil_fee_items.set', 'pupil', id, { fee_item_ids: before }, { fee_item_ids: valid, term_id: termId });
    });
    res.json({ ok: true });
  });
  r.get('/pupils/:id/discounts', ...finance, async (req, res) => {
    const id = uuid.parse(req.params.id);
    await loadPupil(req, id);
    res.json({ discounts: (await pool.query('SELECT id, term_id, kind, fixed_amount, percent, note FROM pupil_discounts WHERE pupil_id=$1 ORDER BY created_at', [id])).rows });
  });
  r.post('/pupils/:id/discounts', ...finance, async (req, res) => {
    const id = uuid.parse(req.params.id);
    const b = z.object({
      term_id: uuid.optional(), kind: z.enum(['bursary', 'sibling', 'staff', 'other']),
      fixed_amount: money(1).optional(), percent: z.number().int().min(1).max(100).optional(), note: optText(120),
    }).refine((x) => (x.fixed_amount === undefined) !== (x.percent === undefined), 'Give either a fixed amount or a percent, not both').parse(req.body);
    await loadPupil(req, id);
    const termId = await termIdFrom(req, b.term_id);
    const row = (await pool.query(
      'INSERT INTO pupil_discounts(school_id, pupil_id, term_id, kind, fixed_amount, percent, note) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *',
      [req.user!.school_id, id, termId, b.kind, b.fixed_amount ?? null, b.percent ?? null, b.note ?? null])).rows[0];
    await audit(pool, req.user!.school_id, req.user!.id, 'discount.create', 'pupil_discount', row.id, null, row);
    res.status(201).json({ discount: row });
  });
  r.delete('/discounts/:id', ...finance, async (req, res) => {
    const id = uuid.parse(req.params.id);
    const d = (await pool.query('SELECT * FROM pupil_discounts WHERE id=$1 AND school_id=$2', [id, req.user!.school_id])).rows[0];
    if (!d) throw new HttpError(404, 'Discount not found');
    await loadPupil(req, d.pupil_id); // campus check
    await pool.query('DELETE FROM pupil_discounts WHERE id=$1', [id]);
    await audit(pool, req.user!.school_id, req.user!.id, 'discount.delete', 'pupil_discount', id, d, null);
    res.json({ ok: true });
  });

  // ---- bills ----
  r.post('/bills/generate', ...finance, async (req, res) => {
    const b = z.object({ campus_id: z.preprocess(emptyToUndef, uuid.optional()) }).parse(req.body ?? {});
    const scope = campusScope(req, b.campus_id ?? null);
    const termId = await currentTermId(req.user!.school_id);
    const result = await tx((c) => billTerm(c, { schoolId: req.user!.school_id, termId, campusId: scope, userId: req.user!.id }));
    res.json(result);
  });
  r.post('/bills/:id/regenerate', ...finance, async (req, res) => {
    const id = uuid.parse(req.params.id);
    const out = await tx((c) => regenerateBill(c, { schoolId: req.user!.school_id, billId: id, userId: req.user!.id, campusId: campusScope(req) }));
    res.json(out);
  });
  r.get('/pupils/:id/statement', ...finance, async (req, res) => {
    res.json(await pupilStatement(req, uuid.parse(req.params.id)));
  });

  // ---- payments ----
  r.post('/pupils/:id/payments', ...finance, async (req, res) => {
    const id = uuid.parse(req.params.id);
    const b = z.object({
      amount: money(1), method: z.enum(METHODS), reference: optText(80), paid_on: z.preprocess(emptyToUndef, dateStr.optional()),
      client_id: z.preprocess(emptyToUndef, uuid.optional()),
    }).parse(req.body);
    if (b.method !== 'cash' && !b.reference) throw new HttpError(400, 'Enter the reference or transaction number for bank and mobile money payments');
    const today = todayStr();
    if (b.paid_on && b.paid_on > today) throw new HttpError(400, 'The payment date cannot be in the future');
    const pupil = await loadPupil(req, id);
    const termId = await currentTermId(req.user!.school_id);
    const { payment, replay } = await tx((c) => recordPayment(c, {
      schoolId: req.user!.school_id, campusId: pupil.campus_id, pupilId: id, termId, amount: b.amount, method: b.method,
      reference: b.reference, paidOn: b.paid_on ?? today, userId: req.user!.id, clientId: b.client_id,
    }));
    if (!replay) await queueReceipt(req.user!.school_id, payment.id, req.user!.id); // after the commit; a message problem never undoes a payment
    res.status(replay ? 200 : 201).json({ payment });
  });
  r.get('/payments', ...finance, async (req, res) => {
    const q = z.object({
      campus_id: z.preprocess(emptyToUndef, uuid.optional()), date: z.preprocess(emptyToUndef, dateStr.optional()),
      method: z.preprocess(emptyToUndef, z.enum(METHODS).optional()), term_id: z.preprocess(emptyToUndef, uuid.optional()),
      limit: z.coerce.number().int().min(1).max(300).default(100),
    }).parse(req.query);
    const scope = campusScope(req, q.campus_id ?? null);
    const rows = (await pool.query(
      `SELECT p.id, p.amount, p.method, p.reference, p.paid_on, p.receipt_no, p.voided_at, p.void_reason, p.pupil_id,
         pu.first_name, pu.last_name, pu.admission_no, cp.name AS campus_name
       FROM payments p JOIN pupils pu ON pu.id=p.pupil_id JOIN campuses cp ON cp.id=p.campus_id
       WHERE p.school_id=$1 AND ($2::uuid IS NULL OR p.campus_id=$2 OR pu.campus_id=$2) AND ($3::date IS NULL OR p.paid_on=$3)
         AND ($4::text IS NULL OR p.method=$4) AND ($5::uuid IS NULL OR p.term_id=$5)
       ORDER BY p.paid_on DESC, p.created_at DESC LIMIT ${q.limit}`,
      [req.user!.school_id, scope, q.date ?? null, q.method ?? null, q.term_id ?? null])).rows;
    res.json({ payments: rows });
  });
  r.get('/payments/:id', ...finance, async (req, res) => {
    const id = uuid.parse(req.params.id);
    const p = (await pool.query(
      `SELECT p.*, u.full_name AS recorded_by_name, cp.name AS campus_name FROM payments p LEFT JOIN users u ON u.id=p.recorded_by
       JOIN campuses cp ON cp.id=p.campus_id WHERE p.id=$1 AND p.school_id=$2
       AND ($3::uuid IS NULL OR p.campus_id=$3 OR p.pupil_id IN (SELECT id FROM pupils WHERE campus_id=$3))`,
      [id, req.user!.school_id, campusScope(req)])).rows[0];
    if (!p) throw new HttpError(404, 'Payment not found');
    const pupil = await loadPupil(req, p.pupil_id);
    const bal = (await pool.query('SELECT charges, paid FROM pupil_balances WHERE pupil_id=$1', [p.pupil_id])).rows[0];
    const school = (await pool.query('SELECT name, motto FROM schools WHERE id=$1', [req.user!.school_id])).rows[0];
    res.json({ payment: p, pupil, school, payment_reference: pupil.admission_no, balance_now: bal.charges - bal.paid });
  });
  r.post('/payments/:id/void', ...finance, async (req, res) => {
    const id = uuid.parse(req.params.id);
    const b = z.object({ reason: z.string().trim().min(3, 'Give a reason for voiding this payment').max(300) }).parse(req.body);
    const row = await tx((c) => voidPayment(c, { schoolId: req.user!.school_id, paymentId: id, campusId: campusScope(req), reason: b.reason, userId: req.user!.id }));
    res.json({ payment: row });
  });

  // ---- reports ----
  r.get('/reports/defaulters', ...finance, async (req, res) => {
    const q = z.object({
      campus_id: z.preprocess(emptyToUndef, uuid.optional()), class_id: z.preprocess(emptyToUndef, uuid.optional()), stream_id: z.preprocess(emptyToUndef, uuid.optional()),
      min_balance: z.coerce.number().int().min(1).max(config.maxMoney).default(1),
    }).parse(req.query);
    const scope = campusScope(req, q.campus_id ?? null);
    const rows = (await pool.query(
      `SELECT p.id, p.admission_no, p.first_name, p.last_name, c.name AS class_name, s.name AS stream_name, cp.name AS campus_name,
         (b.charges - b.paid) AS balance, g.name AS guardian_name, g.phone AS guardian_phone
       FROM pupils p JOIN streams s ON s.id=p.stream_id JOIN classes c ON c.id=s.class_id JOIN campuses cp ON cp.id=p.campus_id
       JOIN pupil_balances b ON b.pupil_id=p.id
       LEFT JOIN LATERAL (SELECT g.name, g.phone FROM pupil_guardians pg JOIN guardians g ON g.id=pg.guardian_id WHERE pg.pupil_id=p.id ORDER BY pg.is_primary DESC, g.created_at LIMIT 1) g ON true
       WHERE p.school_id=$1 AND p.status='active' AND ($2::uuid IS NULL OR p.campus_id=$2) AND ($3::uuid IS NULL OR s.class_id=$3)
         AND ($4::uuid IS NULL OR p.stream_id=$4) AND b.charges - b.paid >= $5
       ORDER BY c.sort_order, s.name, (b.charges - b.paid) DESC`,
      [req.user!.school_id, scope, q.class_id ?? null, q.stream_id ?? null, q.min_balance])).rows;
    // when the school has an instalment plan for this term, say which instalment each family is on
    const cur = (await pool.query('SELECT id FROM terms WHERE school_id=$1 AND is_current', [req.user!.school_id])).rows[0];
    const due = cur ? await instalmentsDue(pool, req.user!.school_id, cur.id, rows.map((x) => x.id)) : new Map();
    for (const x of rows) x.instalment = due.get(x.id) ?? null;
    res.json({ defaulters: rows, total_owed: rows.reduce((s, x) => s + x.balance, 0) });
  });
  r.get('/reports/collections', ...finance, async (req, res) => {
    const q = z.object({ campus_id: z.preprocess(emptyToUndef, uuid.optional()) }).parse(req.query);
    const scope = campusScope(req, q.campus_id ?? null);
    const termId = await currentTermId(req.user!.school_id);
    const today = todayStr();
    res.json({
      date: today, term_id: termId,
      today: await collections(req.user!.school_id, scope, 'p.paid_on = $3::date', today),
      term: await collections(req.user!.school_id, scope, 'p.term_id = $3::uuid', termId),
    });
  });

  return r;
}

async function collections(schoolId: string, scope: string | null, cond: string, param: string) {
  const base = `FROM payments p JOIN campuses cp ON cp.id=p.campus_id WHERE p.school_id=$1 AND ($2::uuid IS NULL OR p.campus_id=$2) AND p.voided_at IS NULL AND ${cond}`;
  const args = [schoolId, scope, param];
  const byMethod = (await pool.query(`SELECT p.method, SUM(p.amount)::bigint AS total, COUNT(*)::int AS count ${base} GROUP BY p.method ORDER BY p.method`, args)).rows;
  const byCampus = (await pool.query(`SELECT cp.name AS campus_name, SUM(p.amount)::bigint AS total, COUNT(*)::int AS count ${base} GROUP BY cp.name ORDER BY cp.name`, args)).rows;
  return { total: byMethod.reduce((s, x) => s + x.total, 0), count: byMethod.reduce((s, x) => s + x.count, 0), by_method: byMethod, by_campus: byCampus };
}

/** Home screen numbers; money fields only for roles that may see fees, and only when the fees module is on. */
export function homeRoutes() {
  const r = Router();
  r.get('/home', async (req, res) => {
    const scope = campusScope(req);
    const schoolId = req.user!.school_id;
    const pupils = (await pool.query(`SELECT COUNT(*)::int AS n FROM pupils WHERE school_id=$1 AND status='active' AND ($2::uuid IS NULL OR campus_id=$2)`, [schoolId, scope])).rows[0].n;
    const feesOn = req.user!.role !== 'teacher' && !!(await pool.query(`SELECT 1 FROM school_modules WHERE school_id=$1 AND module='fees' AND enabled`, [schoolId])).rowCount;
    if (!feesOn) return void res.json({ pupils, fees: null });
    const term = (await pool.query('SELECT id FROM terms WHERE school_id=$1 AND is_current', [schoolId])).rows[0];
    const today = todayStr();
    const sum = async (cond: string, param: any) => Number((await pool.query(
      `SELECT COALESCE(SUM(amount),0)::bigint AS n FROM payments p WHERE school_id=$1 AND ($2::uuid IS NULL OR campus_id=$2) AND voided_at IS NULL AND ${cond}`, [schoolId, scope, param])).rows[0].n);
    const owed = (await pool.query(
      `SELECT COALESCE(SUM(b.charges - b.paid),0)::bigint AS n FROM pupils p JOIN pupil_balances b ON b.pupil_id=p.id
       WHERE p.school_id=$1 AND p.status='active' AND ($2::uuid IS NULL OR p.campus_id=$2) AND b.charges - b.paid > 0`, [schoolId, scope])).rows[0].n;
    res.json({
      pupils,
      fees: { collected_today: await sum('paid_on = $3::date', today), collected_term: term ? await sum('term_id = $3::uuid', term.id) : 0, owed },
    });
  });
  return r;
}
