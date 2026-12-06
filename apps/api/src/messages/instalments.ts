import { Pool, PoolClient } from 'pg';

type Db = Pool | PoolClient;
export type PlanItem = { seq: number; percent: number | null; amount: number | null; due_date: string | null };
export type InstalmentDue = { k: number; n: number; due_date: string | null; target: number; short_by: number; text: string };

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const shortDate = (s: string) => { const [, m, d] = s.slice(0, 10).split('-').map(Number); return `${d} ${MON[m - 1]}`; };

export async function loadPlan(db: Db, schoolId: string, termId: string): Promise<PlanItem[] | null> {
  const plan = (await db.query('SELECT id FROM instalment_plans WHERE school_id=$1 AND term_id=$2', [schoolId, termId])).rows[0];
  if (!plan) return null;
  const items = (await db.query('SELECT seq, percent, amount, due_date FROM instalments WHERE plan_id=$1 ORDER BY seq', [plan.id])).rows;
  return items.length ? items : null;
}

/** Cumulative kwacha that must be paid towards the term's charges by the end of each instalment. */
export function cumulativeTargets(items: PlanItem[], charges: number): number[] {
  const fixed = items.map((i) => (i.percent != null ? Math.floor((charges * i.percent) / 100) : i.amount != null ? i.amount : null));
  const rest = Math.max(0, charges - fixed.reduce<number>((s, x) => s + (x ?? 0), 0));
  const blanks = fixed.filter((x) => x === null).length;
  let run = 0;
  const out = fixed.map((x) => { run += x ?? (blanks ? Math.floor(rest / blanks) : 0); return Math.min(run, charges); });
  if (out.length) out[out.length - 1] = Math.max(out[out.length - 1], charges); // the last instalment clears the term
  return out;
}

/**
 * For each pupil the first instalment not yet covered, or no entry when the school has no plan for the term or the pupil is up to date.
 * Money paid in the term first clears older arrears; what is left counts towards this term's instalments.
 */
export async function instalmentsDue(db: Db, schoolId: string, termId: string, pupilIds: string[]): Promise<Map<string, InstalmentDue>> {
  const out = new Map<string, InstalmentDue>();
  if (!pupilIds.length) return out;
  const items = await loadPlan(db, schoolId, termId);
  if (!items) return out;
  const term = (await db.query('SELECT start_date FROM terms WHERE id=$1 AND school_id=$2', [termId, schoolId])).rows[0];
  if (!term) return out;
  const rows = (await db.query(
    `SELECT p.id,
       COALESCE((SELECT SUM(bl.amount) FROM bills b JOIN bill_lines bl ON bl.bill_id=b.id WHERE b.pupil_id=p.id AND b.term_id=$2 AND bl.kind <> 'arrears'),0)::bigint AS charges,
       COALESCE((SELECT SUM(bl.amount) FROM bills b JOIN terms t ON t.id=b.term_id JOIN bill_lines bl ON bl.bill_id=b.id
                 WHERE b.pupil_id=p.id AND bl.kind <> 'arrears' AND t.start_date < $3),0)::bigint
       - COALESCE((SELECT SUM(pay.amount) FROM payments pay JOIN terms t ON t.id=pay.term_id WHERE pay.pupil_id=p.id AND pay.voided_at IS NULL AND t.start_date < $3),0)::bigint AS arrears,
       COALESCE((SELECT SUM(pay.amount) FROM payments pay WHERE pay.pupil_id=p.id AND pay.term_id=$2 AND pay.voided_at IS NULL),0)::bigint AS paid_term
     FROM pupils p WHERE p.id = ANY($1::uuid[]) AND p.school_id=$4`, [pupilIds, termId, term.start_date, schoolId])).rows;
  for (const r of rows) {
    const charges = Number(r.charges);
    if (charges <= 0) continue;
    const covered = Math.max(0, Number(r.paid_term) - Number(r.arrears));
    const targets = cumulativeTargets(items, charges);
    const idx = targets.findIndex((t) => covered < t);
    if (idx < 0) continue;
    const it = items[idx];
    out.set(r.id, {
      k: it.seq, n: items.length, due_date: it.due_date, target: targets[idx], short_by: targets[idx] - covered,
      text: `Instalment ${it.seq} of ${items.length}${it.due_date ? ` due ${shortDate(it.due_date)}` : ''}.`,
    });
  }
  return out;
}
