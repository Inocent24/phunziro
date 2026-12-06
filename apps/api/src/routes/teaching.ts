import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../db';
import { audit } from '../audit';
import { assertCampus, requireRole } from '../auth';
import { HttpError } from '../util';
import { emptyToUndef, optText, tx, uuid } from '../http';
import { currentTerm, loadStream, visibleStreamIds } from '../teaching';

/** Subjects, who teaches what in each stream, and "My classes". */
export function teachingRoutes() {
  const r = Router();
  const admins = requireRole('owner', 'head');

  r.get('/subjects', async (req, res) => {
    res.json({ subjects: (await pool.query('SELECT id, name, code, level, sort_order, is_active FROM subjects WHERE school_id=$1 ORDER BY sort_order, name', [req.user!.school_id])).rows });
  });
  const subjectBody = z.object({
    name: z.string().trim().min(2).max(60), code: optText(10), level: z.enum(['primary', 'secondary', 'both']), is_active: z.boolean(),
  });
  const dup = async <T>(fn: () => Promise<T>) => {
    try { return await fn(); } catch (e: any) { if (e?.code === '23505') throw new HttpError(409, 'That subject already exists'); throw e; }
  };
  r.post('/subjects', admins, async (req, res) => {
    const b = subjectBody.omit({ is_active: true }).parse(req.body);
    const row = (await dup(() => pool.query(
      `INSERT INTO subjects(school_id, name, code, level, sort_order) VALUES ($1,$2,$3,$4,(SELECT COALESCE(MAX(sort_order),0)+1 FROM subjects WHERE school_id=$1)) RETURNING *`,
      [req.user!.school_id, b.name, b.code ?? null, b.level]))).rows[0];
    await audit(pool, req.user!.school_id, req.user!.id, 'subject.create', 'subject', row.id, null, row);
    res.status(201).json({ subject: row });
  });
  r.patch('/subjects/:id', admins, async (req, res) => {
    const id = uuid.parse(req.params.id);
    const cur = (await pool.query('SELECT * FROM subjects WHERE id=$1 AND school_id=$2', [id, req.user!.school_id])).rows[0];
    if (!cur) throw new HttpError(404, 'Subject not found');
    const m = { ...cur, ...subjectBody.partial().parse(req.body) };
    const row = (await dup(() => pool.query('UPDATE subjects SET name=$2, code=$3, level=$4, is_active=$5 WHERE id=$1 RETURNING *', [id, m.name, m.code ?? null, m.level, m.is_active]))).rows[0];
    await audit(pool, req.user!.school_id, req.user!.id, 'subject.update', 'subject', id, cur, row);
    res.json({ subject: row });
  });

  // ---- who teaches what in a stream ----
  r.get('/streams/:id/subjects', async (req, res) => {
    const stream = await loadStream(req, uuid.parse(req.params.id));
    const rows = (await pool.query(
      `SELECT ss.id, ss.subject_id, sb.name, sb.code, ss.teacher_id, u.full_name AS teacher_name,
         (SELECT COUNT(*)::int FROM assessments a WHERE a.stream_subject_id=ss.id) AS assessments
       FROM stream_subjects ss JOIN subjects sb ON sb.id=ss.subject_id LEFT JOIN users u ON u.id=ss.teacher_id
       WHERE ss.stream_id=$1 ORDER BY sb.sort_order, sb.name`, [stream.id])).rows;
    res.json({ stream, subjects: rows, class_teacher: stream.class_teacher_id });
  });
  /** Replaces the whole list for the stream: subjects, their teachers, and the class teacher. A subject that already has assessments cannot be removed. */
  r.put('/streams/:id/subjects', admins, async (req, res) => {
    const b = z.object({
      class_teacher_id: uuid.nullable().optional(),
      subjects: z.array(z.object({ subject_id: uuid, teacher_id: uuid.nullable() })).max(40),
    }).parse(req.body);
    const stream = await loadStream(req, uuid.parse(req.params.id));
    assertCampus(req, stream.campus_id);
    const staffIds = [...new Set([...b.subjects.map((s) => s.teacher_id), b.class_teacher_id ?? null].filter((x): x is string => !!x))];
    if (staffIds.length) {
      const ok = (await pool.query(
        `SELECT COUNT(*)::int AS n FROM users WHERE id = ANY($1::uuid[]) AND school_id=$2 AND is_active AND role IN ('teacher','head') AND campus_id=$3`, [staffIds, req.user!.school_id, stream.campus_id])).rows[0].n;
      if (ok !== staffIds.length) throw new HttpError(400, 'Teachers must be active staff of this campus');
    }
    const subjIds = b.subjects.map((s) => s.subject_id);
    if (new Set(subjIds).size !== subjIds.length) throw new HttpError(400, 'A subject is listed twice');
    if (subjIds.length && (await pool.query('SELECT COUNT(*)::int AS n FROM subjects WHERE id = ANY($1::uuid[]) AND school_id=$2', [subjIds, req.user!.school_id])).rows[0].n !== subjIds.length) {
      throw new HttpError(400, 'Subject not found');
    }
    const out = await tx(async (c) => {
      const before = (await c.query('SELECT subject_id, teacher_id FROM stream_subjects WHERE stream_id=$1 ORDER BY subject_id', [stream.id])).rows;
      const dropped = (await c.query(
        `SELECT ss.id, sb.name, (SELECT COUNT(*) FROM assessments a WHERE a.stream_subject_id=ss.id)::int AS n
         FROM stream_subjects ss JOIN subjects sb ON sb.id=ss.subject_id WHERE ss.stream_id=$1 AND NOT (ss.subject_id = ANY($2::uuid[]))`, [stream.id, subjIds])).rows;
      const blocked = dropped.find((d) => d.n > 0);
      if (blocked) throw new HttpError(409, `${blocked.name} already has tests or marks in this class, so it cannot be removed`);
      if (dropped.length) await c.query('DELETE FROM stream_subjects WHERE id = ANY($1::uuid[])', [dropped.map((d) => d.id)]);
      for (const s of b.subjects) {
        await c.query(
          `INSERT INTO stream_subjects(school_id, stream_id, subject_id, teacher_id) VALUES ($1,$2,$3,$4)
           ON CONFLICT (stream_id, subject_id) DO UPDATE SET teacher_id=EXCLUDED.teacher_id`, [req.user!.school_id, stream.id, s.subject_id, s.teacher_id]);
      }
      if (b.class_teacher_id !== undefined) await c.query('UPDATE streams SET class_teacher_id=$2 WHERE id=$1', [stream.id, b.class_teacher_id]);
      const after = (await c.query('SELECT subject_id, teacher_id FROM stream_subjects WHERE stream_id=$1 ORDER BY subject_id', [stream.id])).rows;
      await audit(c, req.user!.school_id, req.user!.id, 'stream.teaching', 'stream', stream.id,
        { subjects: before, class_teacher_id: stream.class_teacher_id }, { subjects: after, class_teacher_id: b.class_teacher_id === undefined ? stream.class_teacher_id : b.class_teacher_id });
      return after.length;
    });
    res.json({ ok: true, subjects: out });
  });

  /** Teachers on this campus who can be given classes. */
  r.get('/teachers', admins, async (req, res) => {
    const q = z.object({ campus_id: z.preprocess(emptyToUndef, uuid.optional()) }).parse(req.query);
    const scope = req.user!.role === 'owner' ? (q.campus_id ?? null) : req.user!.campus_id;
    res.json({ teachers: (await pool.query(
      `SELECT u.id, u.full_name, u.campus_id, c.name AS campus_name FROM users u JOIN campuses c ON c.id=u.campus_id
       WHERE u.school_id=$1 AND u.is_active AND u.role IN ('teacher','head') AND ($2::uuid IS NULL OR u.campus_id=$2) ORDER BY c.name, u.full_name`, [req.user!.school_id, scope])).rows });
  });

  // ---- My classes ----
  r.get('/my-classes', async (req, res) => {
    const u = req.user!;
    const ids = await visibleStreamIds(req);
    const term = await currentTerm(u.school_id);
    const streams = ids.length ? (await pool.query(
      `SELECT s.id, s.name, c.name AS class_name, c.sort_order, cp.name AS campus_name, s.class_teacher_id, ct.full_name AS class_teacher_name,
         (SELECT COUNT(*)::int FROM pupils p WHERE p.stream_id=s.id AND p.status='active') AS pupils
       FROM streams s JOIN classes c ON c.id=s.class_id JOIN campuses cp ON cp.id=s.campus_id LEFT JOIN users ct ON ct.id=s.class_teacher_id
       WHERE s.id = ANY($1::uuid[]) ORDER BY cp.name, c.sort_order, s.name`, [ids])).rows : [];
    const subs = ids.length ? (await pool.query(
      `SELECT ss.id, ss.stream_id, ss.subject_id, sb.name, ss.teacher_id, u.full_name AS teacher_name,
         (SELECT COUNT(*)::int FROM assessments a WHERE a.stream_subject_id=ss.id AND a.term_id=$2) AS assessments
       FROM stream_subjects ss JOIN subjects sb ON sb.id=ss.subject_id LEFT JOIN users u ON u.id=ss.teacher_id
       WHERE ss.stream_id = ANY($1::uuid[]) ORDER BY sb.sort_order, sb.name`, [ids, term?.id ?? null])).rows : [];
    const admin = u.role === 'owner' || u.role === 'head';
    res.json({
      term,
      streams: streams.map((s) => ({
        ...s, is_class_teacher: s.class_teacher_id === u.id,
        subjects: subs.filter((x) => x.stream_id === s.id).map((x) => ({ ...x, mine: admin || x.teacher_id === u.id })),
      })),
    });
  });
  return r;
}
