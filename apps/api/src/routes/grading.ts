import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../db';
import { audit } from '../audit';
import { requireRole } from '../auth';
import { HttpError } from '../util';
import { tx, uuid } from '../http';
import { ensureDefaults, templateConfig } from '../defaults';

const owner = requireRole('owner');

const bandBody = z.object({
  min_percent: z.number().min(0).max(100),
  grade: z.string().trim().min(1).max(6),
  points: z.number().int().min(0).max(99).nullable(),
  remark: z.string().trim().max(40).nullable().optional(),
});
const schemeBody = z.object({
  name: z.string().trim().min(2).max(80),
  ranking_method: z.enum(['average_percent', 'best_six_points']),
  best_n: z.number().int().min(1).max(20).default(6),
  compulsory_subject_id: uuid.nullable().default(null),
  bands: z.array(bandBody).min(2).max(15),
}).superRefine((b, ctx) => {
  const mins = b.bands.map((x) => x.min_percent);
  if (new Set(mins).size !== mins.length) ctx.addIssue({ code: 'custom', message: 'Two grades start at the same percent' });
  if (!mins.includes(0)) ctx.addIssue({ code: 'custom', message: 'The lowest grade must start at 0 so every mark gets a grade' });
  const withPts = b.bands.filter((x) => x.points !== null).length;
  if (withPts !== 0 && withPts !== b.bands.length) ctx.addIssue({ code: 'custom', message: 'Give points to every grade, or to none' });
  if (b.ranking_method === 'best_six_points' && withPts === 0) ctx.addIssue({ code: 'custom', message: 'Ranking by best points needs points on every grade' });
});

async function listSchemes(schoolId: string) {
  const schemes = (await pool.query('SELECT id, name, ranking_method, best_n, compulsory_subject_id FROM grading_schemes WHERE school_id=$1 ORDER BY name', [schoolId])).rows;
  const bands = (await pool.query(
    `SELECT b.scheme_id, b.min_percent::float AS min_percent, b.grade, b.points, b.remark FROM grade_bands b JOIN grading_schemes s ON s.id=b.scheme_id
     WHERE s.school_id=$1 ORDER BY b.min_percent DESC`, [schoolId])).rows;
  return schemes.map((s) => ({ ...s, bands: bands.filter((b) => b.scheme_id === s.id).map(({ scheme_id, ...b }) => b) }));
}

/** Grading schemes, report card templates, and which one each class uses. Anyone signed in may read; the owner edits. */
export function gradingRoutes() {
  const r = Router();

  r.get('/grading-schemes', async (req, res) => {
    await ensureDefaults(pool, req.user!.school_id);
    res.json({ schemes: await listSchemes(req.user!.school_id), note: 'The three schemes that come with the system are starting values. Check them against your school\'s own rules.' });
  });
  async function saveScheme(schoolId: string, userId: string, id: string | null, b: z.infer<typeof schemeBody>) {
    return tx(async (c) => {
      if (b.compulsory_subject_id) {
        const ok = (await c.query('SELECT 1 FROM subjects WHERE id=$1 AND school_id=$2', [b.compulsory_subject_id, schoolId])).rowCount;
        if (!ok) throw new HttpError(400, 'Subject not found');
      }
      const before = id ? (await listSchemes(schoolId)).find((s) => s.id === id) : null;
      if (id && !before) throw new HttpError(404, 'Grading scheme not found');
      try {
        if (id) {
          await c.query('UPDATE grading_schemes SET name=$2, ranking_method=$3, best_n=$4, compulsory_subject_id=$5 WHERE id=$1', [id, b.name, b.ranking_method, b.best_n, b.compulsory_subject_id]);
          await c.query('DELETE FROM grade_bands WHERE scheme_id=$1', [id]);
        } else {
          id = (await c.query('INSERT INTO grading_schemes(school_id, name, ranking_method, best_n, compulsory_subject_id) VALUES ($1,$2,$3,$4,$5) RETURNING id',
            [schoolId, b.name, b.ranking_method, b.best_n, b.compulsory_subject_id])).rows[0].id;
        }
      } catch (e: any) {
        if (e?.code === '23505') throw new HttpError(409, 'A grading scheme with that name already exists');
        throw e;
      }
      for (const band of b.bands) {
        await c.query('INSERT INTO grade_bands(scheme_id, min_percent, grade, points, remark) VALUES ($1,$2,$3,$4,$5)', [id, band.min_percent, band.grade, band.points, band.remark ?? null]);
      }
      await audit(c, schoolId, userId, before ? 'grading.update' : 'grading.create', 'grading_scheme', id, before, b);
      return id!;
    });
  }
  r.post('/grading-schemes', owner, async (req, res) => {
    const id = await saveScheme(req.user!.school_id, req.user!.id, null, schemeBody.parse(req.body));
    res.status(201).json({ scheme: (await listSchemes(req.user!.school_id)).find((s) => s.id === id) });
  });
  r.put('/grading-schemes/:id', owner, async (req, res) => {
    const id = await saveScheme(req.user!.school_id, req.user!.id, uuid.parse(req.params.id), schemeBody.parse(req.body));
    res.json({ scheme: (await listSchemes(req.user!.school_id)).find((s) => s.id === id) });
  });

  // ---- report templates ----
  r.get('/report-templates', async (req, res) => {
    await ensureDefaults(pool, req.user!.school_id);
    res.json({ templates: (await pool.query('SELECT id, name, config FROM report_templates WHERE school_id=$1 ORDER BY name', [req.user!.school_id])).rows });
  });
  const tplBody = z.object({ name: z.string().trim().min(2).max(60), config: templateConfig });
  r.post('/report-templates', owner, async (req, res) => {
    const b = tplBody.parse(req.body);
    let row;
    try {
      row = (await pool.query('INSERT INTO report_templates(school_id, name, config) VALUES ($1,$2,$3) RETURNING id, name, config', [req.user!.school_id, b.name, JSON.stringify(b.config)])).rows[0];
    } catch (e: any) {
      if (e?.code === '23505') throw new HttpError(409, 'A template with that name already exists');
      throw e;
    }
    await audit(pool, req.user!.school_id, req.user!.id, 'template.create', 'report_template', row.id, null, row);
    res.status(201).json({ template: row });
  });
  r.put('/report-templates/:id', owner, async (req, res) => {
    const id = uuid.parse(req.params.id);
    const b = tplBody.parse(req.body);
    const cur = (await pool.query('SELECT id, name, config FROM report_templates WHERE id=$1 AND school_id=$2', [id, req.user!.school_id])).rows[0];
    if (!cur) throw new HttpError(404, 'Template not found');
    let row;
    try {
      row = (await pool.query('UPDATE report_templates SET name=$2, config=$3 WHERE id=$1 RETURNING id, name, config', [id, b.name, JSON.stringify(b.config)])).rows[0];
    } catch (e: any) {
      if (e?.code === '23505') throw new HttpError(409, 'A template with that name already exists');
      throw e;
    }
    await audit(pool, req.user!.school_id, req.user!.id, 'template.update', 'report_template', id, cur, row);
    res.json({ template: row });
  });

  // ---- which scheme and template each class uses ----
  r.get('/class-assignments', async (req, res) => {
    await ensureDefaults(pool, req.user!.school_id);
    res.json({ classes: (await pool.query('SELECT id, name, sort_order, grading_scheme_id, report_template_id FROM classes WHERE school_id=$1 ORDER BY sort_order, name', [req.user!.school_id])).rows });
  });
  r.put('/classes/:id/assignment', owner, async (req, res) => {
    const id = uuid.parse(req.params.id);
    const b = z.object({ grading_scheme_id: uuid.nullable(), report_template_id: uuid.nullable() }).parse(req.body);
    const sid = req.user!.school_id;
    const cur = (await pool.query('SELECT id, grading_scheme_id, report_template_id FROM classes WHERE id=$1 AND school_id=$2', [id, sid])).rows[0];
    if (!cur) throw new HttpError(404, 'Class not found');
    if (b.grading_scheme_id && !(await pool.query('SELECT 1 FROM grading_schemes WHERE id=$1 AND school_id=$2', [b.grading_scheme_id, sid])).rowCount) throw new HttpError(400, 'Grading scheme not found');
    if (b.report_template_id && !(await pool.query('SELECT 1 FROM report_templates WHERE id=$1 AND school_id=$2', [b.report_template_id, sid])).rowCount) throw new HttpError(400, 'Template not found');
    await pool.query('UPDATE classes SET grading_scheme_id=$2, report_template_id=$3 WHERE id=$1', [id, b.grading_scheme_id, b.report_template_id]);
    await audit(pool, sid, req.user!.id, 'class.assignment', 'class', id, cur, b);
    res.json({ ok: true });
  });
  return r;
}
