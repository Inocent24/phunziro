import { PoolClient } from 'pg';
import { audit } from './audit';
import { computeBillLines, sumLines, BillLine } from './feesCalc';
import { HttpError } from './util';

/** Unpaid balance from all EARLIER terms (charges minus valid payments made in those terms). Negative = the family has credit. */
export async function arrearsFor(c: PoolClient, pupilIds: string[], termStart: string): Promise<Map<string, number>> {
  if (!pupilIds.length) return new Map();
  const r = await c.query(
    `SELECT p.id,
       COALESCE((SELECT SUM(bl.amount) FROM bills b JOIN terms t ON t.id=b.term_id JOIN bill_lines bl ON bl.bill_id=b.id
                 WHERE b.pupil_id=p.id AND bl.kind <> 'arrears' AND t.start_date < $2), 0)
       - COALESCE((SELECT SUM(pay.amount) FROM payments pay JOIN terms t ON t.id=pay.term_id
                 WHERE pay.pupil_id=p.id AND pay.voided_at IS NULL AND t.start_date < $2), 0) AS arrears
     FROM pupils p WHERE p.id = ANY($1::uuid[])`, [pupilIds, termStart]);
  return new Map(r.rows.map((x) => [x.id as string, Number(x.arrears)]));
}

async function insertLines(c: PoolClient, billId: string, lines: BillLine[]) {
  if (!lines.length) return;
  await c.query(
    `INSERT INTO bill_lines(bill_id, kind, description, amount, sort)
     SELECT $1, k, d, a, s FROM unnest($2::text[], $3::text[], $4::bigint[], $5::int[]) AS t(k, d, a, s)`,
    [billId, lines.map((l) => l.kind), lines.map((l) => l.description), lines.map((l) => l.amount), lines.map((_, i) => i)]);
}

async function insertBill(c: PoolClient, schoolId: string, pupilId: string, termId: string, userId: string, lines: BillLine[]): Promise<string | null> {
  const bill = (await c.query(
    `INSERT INTO bills(school_id, pupil_id, term_id, total, generated_by) VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (pupil_id, term_id) DO NOTHING RETURNING id`, [schoolId, pupilId, termId, sumLines(lines), userId])).rows[0];
  if (!bill) return null;
  await insertLines(c, bill.id, lines);
  return bill.id;
}

async function termOf(c: PoolClient, schoolId: string, termId: string) {
  const t = (await c.query('SELECT id, start_date FROM terms WHERE id=$1 AND school_id=$2', [termId, schoolId])).rows[0];
  if (!t) throw new HttpError(404, 'Term not found');
  return t as { id: string; start_date: string };
}

async function loadItems(c: PoolClient, termId: string) {
  const byClass = new Map<string, { id: string; name: string; amount: number; optional: boolean; campus_id: string | null }[]>();
  for (const it of (await c.query('SELECT id, class_id, campus_id, name, amount, optional FROM fee_items WHERE term_id=$1 ORDER BY optional, amount DESC, name', [termId])).rows) {
    if (!byClass.has(it.class_id)) byClass.set(it.class_id, []);
    byClass.get(it.class_id)!.push({ id: it.id, name: it.name, amount: it.amount, optional: it.optional, campus_id: it.campus_id });
  }
  return byClass;
}
const group = <T extends { pupil_id: string }>(rows: T[]) => {
  const m = new Map<string, T[]>();
  for (const r of rows) m.set(r.pupil_id, [...(m.get(r.pupil_id) ?? []), r]);
  return m;
};

/**
 * "Bill the term": one bill for every ACTIVE pupil in scope that has none yet for this term.
 * compulsory items + the optional items the pupil takes - discounts, plus an "Arrears brought forward" line.
 * Idempotent: pupils already billed are skipped.
 */
export async function billTerm(c: PoolClient, o: { schoolId: string; termId: string; campusId: string | null; userId: string }) {
  const term = await termOf(c, o.schoolId, o.termId);
  const inScope = (await c.query(
    `SELECT p.id, p.campus_id, s.class_id, EXISTS (SELECT 1 FROM bills b WHERE b.pupil_id=p.id AND b.term_id=$3) AS billed
     FROM pupils p JOIN streams s ON s.id=p.stream_id
     WHERE p.school_id=$1 AND p.status='active' AND ($2::uuid IS NULL OR p.campus_id=$2) ORDER BY p.id`, [o.schoolId, o.campusId, o.termId])).rows;
  const todo = inScope.filter((p) => !p.billed);
  const ids = todo.map((p) => p.id as string);
  const items = await loadItems(c, o.termId);
  const taken = group((await c.query(
    `SELECT pfi.pupil_id, pfi.fee_item_id FROM pupil_fee_items pfi JOIN fee_items f ON f.id=pfi.fee_item_id WHERE f.term_id=$1 AND pfi.pupil_id = ANY($2::uuid[])`,
    [o.termId, ids])).rows);
  const disc = group((await c.query(
    `SELECT pupil_id, kind, fixed_amount, percent, note FROM pupil_discounts WHERE term_id=$1 AND pupil_id = ANY($2::uuid[]) ORDER BY created_at`,
    [o.termId, ids])).rows);
  const arrears = await arrearsFor(c, ids, term.start_date);
  let created = 0;
  let total = 0;
  for (const p of todo) {
    const lines = computeBillLines({
      items: (items.get(p.class_id) ?? []).filter((i) => !i.campus_id || i.campus_id === p.campus_id),
      takenOptionalIds: new Set((taken.get(p.id) ?? []).map((x) => x.fee_item_id)),
      discounts: disc.get(p.id) ?? [],
      arrears: arrears.get(p.id) ?? 0,
    });
    const id = await insertBill(c, o.schoolId, p.id, o.termId, o.userId, lines);
    if (id) { created++; total += sumLines(lines); }
  }
  const result = { created, skipped: inScope.length - created, total_billed: total };
  await audit(c, o.schoolId, o.userId, 'bill.generate_term', 'term', o.termId, null, { ...result, campus_id: o.campusId });
  return result;
}

/** Rebuild one pupil's bill from the current fee structure. Only allowed while the pupil has no valid payment in that term. */
export async function regenerateBill(c: PoolClient, o: { schoolId: string; billId: string; userId: string; campusId: string | null }) {
  const bill = (await c.query(
    `SELECT b.*, s.class_id, p.campus_id FROM bills b JOIN pupils p ON p.id=b.pupil_id JOIN streams s ON s.id=p.stream_id
     WHERE b.id=$1 AND b.school_id=$2 AND ($3::uuid IS NULL OR p.campus_id=$3) FOR UPDATE OF b`, [o.billId, o.schoolId, o.campusId])).rows[0];
  if (!bill) throw new HttpError(404, 'Bill not found');
  const paid = (await c.query('SELECT COUNT(*)::int AS n FROM payments WHERE pupil_id=$1 AND term_id=$2 AND voided_at IS NULL', [bill.pupil_id, bill.term_id])).rows[0].n;
  if (paid > 0) throw new HttpError(409, 'This bill already has payments, so it cannot be regenerated. Void the payments first.');
  const term = await termOf(c, o.schoolId, bill.term_id);
  const before = (await c.query('SELECT kind, description, amount FROM bill_lines WHERE bill_id=$1 ORDER BY sort', [bill.id])).rows;
  const items = ((await loadItems(c, bill.term_id)).get(bill.class_id) ?? []).filter((i) => !i.campus_id || i.campus_id === bill.campus_id);
  const taken = (await c.query(
    `SELECT pfi.fee_item_id FROM pupil_fee_items pfi JOIN fee_items f ON f.id=pfi.fee_item_id WHERE pfi.pupil_id=$1 AND f.term_id=$2`, [bill.pupil_id, bill.term_id])).rows;
  const discounts = (await c.query('SELECT kind, fixed_amount, percent, note FROM pupil_discounts WHERE pupil_id=$1 AND term_id=$2 ORDER BY created_at', [bill.pupil_id, bill.term_id])).rows;
  const arrears = (await arrearsFor(c, [bill.pupil_id], term.start_date)).get(bill.pupil_id) ?? 0;
  const lines = computeBillLines({ items, takenOptionalIds: new Set(taken.map((x) => x.fee_item_id)), discounts, arrears });
  await c.query('DELETE FROM bill_lines WHERE bill_id=$1', [bill.id]);
  await insertLines(c, bill.id, lines);
  await c.query('UPDATE bills SET total=$2 WHERE id=$1', [bill.id, sumLines(lines)]);
  await audit(c, o.schoolId, o.userId, 'bill.regenerate', 'bill', bill.id, { total: bill.total, lines: before }, { total: sumLines(lines), lines });
  return { total: sumLines(lines), lines };
}
