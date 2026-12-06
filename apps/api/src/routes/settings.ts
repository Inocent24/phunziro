import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../db';
import { audit } from '../audit';
import { assertCampus, campusScope, requireRole } from '../auth';
import { HttpError } from '../util';
import { dateStr, emptyToUndef, optText, tx, uuid } from '../http';

const owner = requireRole('owner');

/** School settings, modules, campuses, academic years and terms, classes, streams. Reads: everyone. Writes: owner (streams: owner or head). */
export function settingsRoutes() {
  const r = Router();

  // ---- school ----
  r.get('/school', async (req, res) => {
    const school = (await pool.query('SELECT id, name, motto, level, receipt_prefix, term_label, class_label, hold_reports_until_fees_cleared FROM schools WHERE id=$1', [req.user!.school_id])).rows[0];
    res.json({ school });
  });
  r.patch('/school', owner, async (req, res) => {
    const b = z.object({
      name: z.string().trim().min(2).max(120),
      motto: optText(160),
      level: z.enum(['primary', 'secondary', 'both']),
      receipt_prefix: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{1,8}$/, 'Receipt prefix: 1 to 8 letters or numbers'),
      term_label: z.string().trim().min(1).max(20),
      class_label: z.string().trim().min(1).max(20),
      hold_reports_until_fees_cleared: z.boolean(),
    }).partial().parse(req.body);
    const cur = (await pool.query('SELECT name, motto, level, receipt_prefix, term_label, class_label, hold_reports_until_fees_cleared FROM schools WHERE id=$1', [req.user!.school_id])).rows[0];
    const m = { ...cur, ...b };
    const row = (await pool.query(
      'UPDATE schools SET name=$2, motto=$3, level=$4, receipt_prefix=$5, term_label=$6, class_label=$7, hold_reports_until_fees_cleared=$8 WHERE id=$1 RETURNING id, name, motto, level, receipt_prefix, term_label, class_label, hold_reports_until_fees_cleared',
      [req.user!.school_id, m.name, m.motto ?? null, m.level, m.receipt_prefix, m.term_label, m.class_label, m.hold_reports_until_fees_cleared])).rows[0];
    await audit(pool, req.user!.school_id, req.user!.id, 'school.update', 'school', req.user!.school_id, cur, row);
    res.json({ school: row });
  });

  // ---- modules ----
  r.get('/modules', async (req, res) => {
    const rows = (await pool.query('SELECT module, enabled FROM school_modules WHERE school_id=$1 ORDER BY module', [req.user!.school_id])).rows;
    res.json({ modules: rows });
  });
  r.put('/modules/:module', owner, async (req, res) => {
    const module = z.enum(['fees', 'attendance', 'marks', 'messages']).parse(req.params.module);
    const b = z.object({ enabled: z.boolean() }).parse(req.body);
    await pool.query(
      `INSERT INTO school_modules(school_id, module, enabled) VALUES ($1,$2,$3) ON CONFLICT (school_id, module) DO UPDATE SET enabled=$3`,
      [req.user!.school_id, module, b.enabled]);
    await audit(pool, req.user!.school_id, req.user!.id, 'module.set', 'school_module', module, null, b);
    res.json({ module, enabled: b.enabled });
  });

  // ---- campuses ----
  r.get('/campuses', async (req, res) => {
    const scope = campusScope(req);
    const rows = (await pool.query(
      'SELECT id, name, location, is_active FROM campuses WHERE school_id=$1 AND ($2::uuid IS NULL OR id=$2) ORDER BY name',
      [req.user!.school_id, scope])).rows;
    res.json({ campuses: rows });
  });
  const campusBody = z.object({ name: z.string().trim().min(2).max(80), location: optText(120), is_active: z.boolean().optional() });
  const dupName = async <T>(fn: () => Promise<T>, what: string) => {
    try { return await fn(); } catch (e: any) {
      if (e?.code === '23505') throw new HttpError(409, `That ${what} already exists`);
      throw e;
    }
  };
  r.post('/campuses', owner, async (req, res) => {
    const b = campusBody.parse(req.body);
    const row = (await dupName(() => pool.query('INSERT INTO campuses(school_id, name, location) VALUES ($1,$2,$3) RETURNING *',
      [req.user!.school_id, b.name, b.location ?? null]), 'campus')).rows[0];
    await audit(pool, req.user!.school_id, req.user!.id, 'campus.create', 'campus', row.id, null, row);
    res.status(201).json({ campus: row });
  });
  r.patch('/campuses/:id', owner, async (req, res) => {
    const id = uuid.parse(req.params.id);
    const b = campusBody.partial().parse(req.body);
    const cur = (await pool.query('SELECT * FROM campuses WHERE id=$1 AND school_id=$2', [id, req.user!.school_id])).rows[0];
    if (!cur) throw new HttpError(404, 'Campus not found');
    const m = { ...cur, ...b };
    const row = (await dupName(() => pool.query('UPDATE campuses SET name=$2, location=$3, is_active=$4 WHERE id=$1 RETURNING *',
      [id, m.name, m.location ?? null, m.is_active]), 'campus')).rows[0];
    await audit(pool, req.user!.school_id, req.user!.id, 'campus.update', 'campus', id, cur, row);
    res.json({ campus: row });
  });

  // ---- academic years and terms ----
  r.get('/terms', async (req, res) => {
    const rows = (await pool.query(
      `SELECT t.id, t.number, t.start_date, t.end_date, t.is_current, y.id AS year_id, y.name AS year_name
       FROM terms t JOIN academic_years y ON y.id = t.academic_year_id WHERE t.school_id=$1 ORDER BY t.start_date DESC`,
      [req.user!.school_id])).rows;
    res.json({ terms: rows });
  });
  r.post('/academic-years', owner, async (req, res) => {
    const b = z.object({
      name: z.string().trim().min(2).max(40),
      start_date: dateStr, end_date: dateStr,
      terms: z.array(z.object({ number: z.number().int().min(1).max(3), start_date: dateStr, end_date: dateStr })).min(1).max(3),
    }).parse(req.body);
    const out = await tx(async (c) => {
      let y;
      try {
        y = (await c.query('INSERT INTO academic_years(school_id, name, start_date, end_date) VALUES ($1,$2,$3,$4) RETURNING *',
          [req.user!.school_id, b.name, b.start_date, b.end_date])).rows[0];
      } catch (e: any) {
        if (e?.code === '23505') throw new HttpError(409, 'That academic year already exists');
        throw e;
      }
      const hasCurrent = (await c.query('SELECT 1 FROM terms WHERE school_id=$1 AND is_current', [req.user!.school_id])).rowCount;
      const terms = [];
      for (const [i, t] of b.terms.entries()) {
        terms.push((await c.query(
          'INSERT INTO terms(school_id, academic_year_id, number, start_date, end_date, is_current) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *',
          [req.user!.school_id, y.id, t.number, t.start_date, t.end_date, !hasCurrent && i === 0])).rows[0]);
      }
      await audit(c, req.user!.school_id, req.user!.id, 'academic_year.create', 'academic_year', y.id, null, { ...y, terms });
      return { year: y, terms };
    });
    res.status(201).json(out);
  });
  r.patch('/terms/:id', owner, async (req, res) => {
    const id = uuid.parse(req.params.id);
    const b = z.object({ start_date: dateStr, end_date: dateStr }).partial().parse(req.body);
    const cur = (await pool.query('SELECT * FROM terms WHERE id=$1 AND school_id=$2', [id, req.user!.school_id])).rows[0];
    if (!cur) throw new HttpError(404, 'Term not found');
    const m = { ...cur, ...b };
    const row = (await pool.query('UPDATE terms SET start_date=$2, end_date=$3 WHERE id=$1 RETURNING *', [id, m.start_date, m.end_date])).rows[0];
    await audit(pool, req.user!.school_id, req.user!.id, 'term.update', 'term', id, cur, row);
    res.json({ term: row });
  });
  r.post('/terms/:id/current', owner, async (req, res) => {
    const id = uuid.parse(req.params.id);
    await tx(async (c) => {
      const t = (await c.query('SELECT id FROM terms WHERE id=$1 AND school_id=$2', [id, req.user!.school_id])).rows[0];
      if (!t) throw new HttpError(404, 'Term not found');
      await c.query('UPDATE terms SET is_current = false WHERE school_id=$1 AND is_current', [req.user!.school_id]);
      await c.query('UPDATE terms SET is_current = true WHERE id=$1', [id]);
      await audit(c, req.user!.school_id, req.user!.id, 'term.set_current', 'term', id);
    });
    res.json({ ok: true });
  });

  // ---- classes ----
  r.get('/classes', async (req, res) => {
    res.json({ classes: (await pool.query('SELECT id, name, level, sort_order FROM classes WHERE school_id=$1 ORDER BY sort_order, name', [req.user!.school_id])).rows });
  });
  const classBody = z.object({ name: z.string().trim().min(1).max(40), level: z.enum(['primary', 'secondary']), sort_order: z.number().int().min(0).max(100) });
  r.post('/classes', owner, async (req, res) => {
    const b = classBody.parse(req.body);
    const row = (await dupName(() => pool.query('INSERT INTO classes(school_id, name, level, sort_order) VALUES ($1,$2,$3,$4) RETURNING *',
      [req.user!.school_id, b.name, b.level, b.sort_order]), 'class')).rows[0];
    await audit(pool, req.user!.school_id, req.user!.id, 'class.create', 'class', row.id, null, row);
    res.status(201).json({ class: row });
  });
  r.patch('/classes/:id', owner, async (req, res) => {
    const id = uuid.parse(req.params.id);
    const cur = (await pool.query('SELECT * FROM classes WHERE id=$1 AND school_id=$2', [id, req.user!.school_id])).rows[0];
    if (!cur) throw new HttpError(404, 'Class not found');
    const m = { ...cur, ...classBody.partial().parse(req.body) };
    const row = (await dupName(() => pool.query('UPDATE classes SET name=$2, level=$3, sort_order=$4 WHERE id=$1 RETURNING *',
      [id, m.name, m.level, m.sort_order]), 'class')).rows[0];
    await audit(pool, req.user!.school_id, req.user!.id, 'class.update', 'class', id, cur, row);
    res.json({ class: row });
  });

  // ---- streams (per campus) ----
  r.get('/streams', async (req, res) => {
    const q = z.object({ campus_id: z.preprocess(emptyToUndef, uuid.optional()) }).parse(req.query);
    const scope = campusScope(req, q.campus_id ?? null);
    const rows = (await pool.query(
      `SELECT s.id, s.name, s.campus_id, s.class_id, c.name AS class_name, cp.name AS campus_name,
         (SELECT COUNT(*)::int FROM pupils p WHERE p.stream_id=s.id AND p.status='active') AS active_pupils
       FROM streams s JOIN classes c ON c.id=s.class_id JOIN campuses cp ON cp.id=s.campus_id
       WHERE s.school_id=$1 AND ($2::uuid IS NULL OR s.campus_id=$2) ORDER BY cp.name, c.sort_order, s.name`,
      [req.user!.school_id, scope])).rows;
    res.json({ streams: rows });
  });
  r.post('/streams', requireRole('owner', 'head'), async (req, res) => {
    const b = z.object({ campus_id: uuid, class_id: uuid, name: z.string().trim().min(1).max(20) }).parse(req.body);
    assertCampus(req, b.campus_id);
    const ok = (await pool.query(
      'SELECT (SELECT 1 FROM campuses WHERE id=$1 AND school_id=$3) AS c, (SELECT 1 FROM classes WHERE id=$2 AND school_id=$3) AS k',
      [b.campus_id, b.class_id, req.user!.school_id])).rows[0];
    if (!ok.c || !ok.k) throw new HttpError(400, 'Campus or class not found');
    const row = (await dupName(() => pool.query('INSERT INTO streams(school_id, campus_id, class_id, name) VALUES ($1,$2,$3,$4) RETURNING *',
      [req.user!.school_id, b.campus_id, b.class_id, b.name]), 'stream')).rows[0];
    await audit(pool, req.user!.school_id, req.user!.id, 'stream.create', 'stream', row.id, null, row);
    res.status(201).json({ stream: row });
  });
  r.patch('/streams/:id', requireRole('owner', 'head'), async (req, res) => {
    const id = uuid.parse(req.params.id);
    const b = z.object({ name: z.string().trim().min(1).max(20) }).parse(req.body);
    const cur = (await pool.query('SELECT * FROM streams WHERE id=$1 AND school_id=$2', [id, req.user!.school_id])).rows[0];
    if (!cur) throw new HttpError(404, 'Stream not found');
    assertCampus(req, cur.campus_id);
    const row = (await dupName(() => pool.query('UPDATE streams SET name=$2 WHERE id=$1 RETURNING *', [id, b.name]), 'stream')).rows[0];
    await audit(pool, req.user!.school_id, req.user!.id, 'stream.update', 'stream', id, cur, row);
    res.json({ stream: row });
  });
  return r;
}
