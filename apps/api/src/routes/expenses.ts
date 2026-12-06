import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../db';
import { audit } from '../audit';
import { assertCampus, campusScope, requireModule, requireRole } from '../auth';
import { HttpError, todayStr } from '../util';
import { dateStr, emptyToUndef, money, optText, uuid } from '../http';
import { loadTerm } from '../teaching';

const finance = [requireRole('owner', 'head', 'bursar'), requireModule('fees')];
const METHODS = ['cash', 'bank', 'airtel_money', 'tnm_mpamba'] as const;

/** Expenses (money out) and the cash-flow summary (money in vs out). An expense is voided with a reason, never deleted. */
export function expenseRoutes() {
  const r = Router();

  // ---- categories (school-wide, editable) ----
  r.get('/expense-categories', ...finance, async (req, res) => {
    res.json({ categories: (await pool.query('SELECT id, name, is_active FROM expense_categories WHERE school_id=$1 ORDER BY is_active DESC, name', [req.user!.school_id])).rows });
  });
  const catName = z.string().trim().min(2).max(60);
  r.post('/expense-categories', ...finance, async (req, res) => {
    const b = z.object({ name: catName }).parse(req.body);
    let row;
    try { row = (await pool.query('INSERT INTO expense_categories(school_id, name) VALUES ($1,$2) RETURNING id, name, is_active', [req.user!.school_id, b.name])).rows[0]; }
    catch (e: any) { if (e?.code === '23505') throw new HttpError(409, 'That category already exists'); throw e; }
    await audit(pool, req.user!.school_id, req.user!.id, 'expense_category.create', 'expense_category', row.id, null, row);
    res.status(201).json({ category: row });
  });
  r.patch('/expense-categories/:id', requireRole('owner', 'head'), requireModule('fees'), async (req, res) => {
    const id = uuid.parse(req.params.id);
    const b = z.object({ name: catName, is_active: z.boolean() }).partial().parse(req.body);
    const cur = (await pool.query('SELECT id, name, is_active FROM expense_categories WHERE id=$1 AND school_id=$2', [id, req.user!.school_id])).rows[0];
    if (!cur) throw new HttpError(404, 'Category not found');
    const m = { ...cur, ...b };
    let row;
    try { row = (await pool.query('UPDATE expense_categories SET name=$2, is_active=$3 WHERE id=$1 RETURNING id, name, is_active', [id, m.name, m.is_active])).rows[0]; }
    catch (e: any) { if (e?.code === '23505') throw new HttpError(409, 'That category already exists'); throw e; }
    await audit(pool, req.user!.school_id, req.user!.id, 'expense_category.update', 'expense_category', id, cur, row);
    res.json({ category: row });
  });

  // ---- expenses ----
  r.get('/expenses', ...finance, async (req, res) => {
    const q = z.object({
      campus_id: z.preprocess(emptyToUndef, uuid.optional()), category_id: z.preprocess(emptyToUndef, uuid.optional()),
      from: z.preprocess(emptyToUndef, dateStr.optional()), to: z.preprocess(emptyToUndef, dateStr.optional()), limit: z.coerce.number().int().min(1).max(300).default(100),
    }).parse(req.query);
    const scope = campusScope(req, q.campus_id ?? null);
    const rows = (await pool.query(
      `SELECT e.id, e.spent_on, e.amount, e.paid_to, e.method, e.reference, e.note, e.voided_at, e.void_reason, e.campus_id, cp.name AS campus_name,
         c.name AS category_name, e.category_id, u.full_name AS recorded_by_name
       FROM expenses e JOIN campuses cp ON cp.id=e.campus_id JOIN expense_categories c ON c.id=e.category_id LEFT JOIN users u ON u.id=e.recorded_by
       WHERE e.school_id=$1 AND ($2::uuid IS NULL OR e.campus_id=$2) AND ($3::uuid IS NULL OR e.category_id=$3) AND ($4::date IS NULL OR e.spent_on >= $4) AND ($5::date IS NULL OR e.spent_on <= $5)
       ORDER BY e.spent_on DESC, e.created_at DESC LIMIT ${q.limit}`, [req.user!.school_id, scope, q.category_id ?? null, q.from ?? null, q.to ?? null])).rows;
    res.json({ expenses: rows, total: rows.filter((x) => !x.voided_at).reduce((s, x) => s + x.amount, 0) });
  });
  r.post('/expenses', ...finance, async (req, res) => {
    const b = z.object({
      campus_id: z.preprocess(emptyToUndef, uuid.optional()), category_id: uuid, spent_on: z.preprocess(emptyToUndef, dateStr.optional()), amount: money(1),
      paid_to: z.string().trim().min(1, 'Say who was paid').max(120), method: z.enum(METHODS), reference: optText(80), note: optText(300),
    }).parse(req.body);
    const sid = req.user!.school_id;
    const campusId = campusScope(req, b.campus_id ?? null);
    if (!campusId) throw new HttpError(400, 'Choose the campus this expense belongs to');
    assertCampus(req, campusId);
    if (!(await pool.query('SELECT 1 FROM campuses WHERE id=$1 AND school_id=$2', [campusId, sid])).rowCount) throw new HttpError(400, 'Campus not found');
    const cat = (await pool.query('SELECT is_active FROM expense_categories WHERE id=$1 AND school_id=$2', [b.category_id, sid])).rows[0];
    if (!cat) throw new HttpError(400, 'Category not found');
    if (!cat.is_active) throw new HttpError(400, 'That category is switched off');
    const today = todayStr();
    if (b.spent_on && b.spent_on > today) throw new HttpError(400, 'The date cannot be in the future');
    if (b.method !== 'cash' && !b.reference) throw new HttpError(400, 'Enter the reference or transaction number for bank and mobile money payments');
    const row = (await pool.query(
      `INSERT INTO expenses(school_id, campus_id, category_id, spent_on, amount, paid_to, method, reference, note, recorded_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
      [sid, campusId, b.category_id, b.spent_on ?? today, b.amount, b.paid_to, b.method, b.reference ?? null, b.note ?? null, req.user!.id])).rows[0];
    await audit(pool, sid, req.user!.id, 'expense.create', 'expense', row.id, null, { amount: b.amount, category_id: b.category_id, paid_to: b.paid_to, method: b.method, spent_on: row.spent_on, campus_id: campusId });
    res.status(201).json({ expense: row });
  });
  r.post('/expenses/:id/void', ...finance, async (req, res) => {
    const id = uuid.parse(req.params.id);
    const b = z.object({ reason: z.string().trim().min(3, 'Give a reason for voiding this expense').max(300) }).parse(req.body);
    const scope = campusScope(req);
    const cur = (await pool.query('SELECT * FROM expenses WHERE id=$1 AND school_id=$2 AND ($3::uuid IS NULL OR campus_id=$3)', [id, req.user!.school_id, scope])).rows[0];
    if (!cur) throw new HttpError(404, 'Expense not found');
    if (cur.voided_at) throw new HttpError(409, 'This expense is already voided');
    const row = (await pool.query('UPDATE expenses SET voided_at=now(), voided_by=$2, void_reason=$3 WHERE id=$1 AND voided_at IS NULL RETURNING *', [id, req.user!.id, b.reason])).rows[0];
    if (!row) throw new HttpError(409, 'This expense is already voided');
    await audit(pool, req.user!.school_id, req.user!.id, 'expense.void', 'expense', id, { amount: cur.amount, voided: false }, { voided: true, reason: b.reason });
    res.json({ expense: row });
  });

  // ---- cash flow: money in (payments) against money out (expenses) ----
  r.get('/reports/cash-flow', ...finance, async (req, res) => {
    const q = z.object({ term_id: z.preprocess(emptyToUndef, uuid.optional()), campus_id: z.preprocess(emptyToUndef, uuid.optional()) }).parse(req.query);
    const sid = req.user!.school_id;
    const scope = campusScope(req, q.campus_id ?? null);
    const term = await loadTerm(sid, q.term_id);
    // money in belongs to the term it was paid for (payments.term_id); money out belongs to the term its date falls in
    const inBy = (await pool.query(
      `SELECT cp.id AS campus_id, cp.name AS campus_name, COALESCE(SUM(p.amount),0)::bigint AS total FROM campuses cp
       LEFT JOIN payments p ON p.campus_id=cp.id AND p.voided_at IS NULL AND p.term_id=$2
       WHERE cp.school_id=$1 AND ($3::uuid IS NULL OR cp.id=$3) GROUP BY cp.id, cp.name ORDER BY cp.name`, [sid, term.id, scope])).rows;
    const outBy = (await pool.query(
      `SELECT cp.id AS campus_id, COALESCE(SUM(e.amount),0)::bigint AS total FROM campuses cp
       LEFT JOIN expenses e ON e.campus_id=cp.id AND e.voided_at IS NULL AND e.spent_on BETWEEN $2 AND $3
       WHERE cp.school_id=$1 AND ($4::uuid IS NULL OR cp.id=$4) GROUP BY cp.id`, [sid, term.start_date, term.end_date, scope])).rows;
    const outMap = new Map(outBy.map((x) => [x.campus_id, x.total as number]));
    const by_campus = inBy.map((x) => ({ campus_id: x.campus_id, campus_name: x.campus_name, money_in: x.total, money_out: outMap.get(x.campus_id) ?? 0, net: x.total - (outMap.get(x.campus_id) ?? 0) }));
    const by_category = (await pool.query(
      `SELECT c.name AS category_name, SUM(e.amount)::bigint AS total FROM expenses e JOIN expense_categories c ON c.id=e.category_id
       WHERE e.school_id=$1 AND e.voided_at IS NULL AND e.spent_on BETWEEN $2 AND $3 AND ($4::uuid IS NULL OR e.campus_id=$4) GROUP BY c.name ORDER BY SUM(e.amount) DESC`,
      [sid, term.start_date, term.end_date, scope])).rows;
    const months = (await pool.query(
      `WITH m AS (
         SELECT to_char(date_trunc('month', p.paid_on), 'YYYY-MM') AS month, SUM(p.amount)::bigint AS money_in, 0::bigint AS money_out FROM payments p
         WHERE p.school_id=$1 AND p.voided_at IS NULL AND p.term_id=$2 AND ($5::uuid IS NULL OR p.campus_id=$5) GROUP BY 1
         UNION ALL
         SELECT to_char(date_trunc('month', e.spent_on), 'YYYY-MM'), 0, SUM(e.amount)::bigint FROM expenses e
         WHERE e.school_id=$1 AND e.voided_at IS NULL AND e.spent_on BETWEEN $3 AND $4 AND ($5::uuid IS NULL OR e.campus_id=$5) GROUP BY 1)
       SELECT month, SUM(money_in)::bigint AS money_in, SUM(money_out)::bigint AS money_out FROM m GROUP BY month ORDER BY month`,
      [sid, term.id, term.start_date, term.end_date, scope])).rows.map((x) => ({ ...x, net: x.money_in - x.money_out }));
    // every term at a glance
    const terms = (await pool.query(
      `SELECT t.id, t.number, y.name AS year_name, t.start_date,
         COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.term_id=t.id AND p.voided_at IS NULL AND ($2::uuid IS NULL OR p.campus_id=$2)),0)::bigint AS money_in,
         COALESCE((SELECT SUM(e.amount) FROM expenses e WHERE e.school_id=t.school_id AND e.voided_at IS NULL AND e.spent_on BETWEEN t.start_date AND t.end_date AND ($2::uuid IS NULL OR e.campus_id=$2)),0)::bigint AS money_out
       FROM terms t JOIN academic_years y ON y.id=t.academic_year_id WHERE t.school_id=$1 ORDER BY t.start_date DESC`, [sid, scope])).rows.map((x) => ({ ...x, net: x.money_in - x.money_out }));
    const money_in = by_campus.reduce((s, x) => s + x.money_in, 0), money_out = by_campus.reduce((s, x) => s + x.money_out, 0);
    res.json({ term: { id: term.id, number: term.number, year_name: term.year_name, start_date: term.start_date, end_date: term.end_date }, money_in, money_out, net: money_in - money_out, by_campus, by_category, months, terms });
  });
  return r;
}
