import { Request, Router } from 'express';
import { z } from 'zod';
import { pool } from '../db';
import { audit } from '../audit';
import { campusScope, requireModule } from '../auth';
import { HttpError, todayStr } from '../util';
import { emptyToUndef, tx, uuid } from '../http';
import { gradeFor, round1, subjectPercent } from '../grading';
import { schemeFor } from '../results';
import { canReadSubject, canWriteSubject, loadStreamSubject, loadTerm } from '../teaching';
import { capTs } from './attendance';

const clientTs = z.string().datetime({ offset: true });
const MAX_BATCH = 1000;
const score = z.number().finite().nullable();
const row = z.object({ client_uuid: uuid, assessment_id: uuid, pupil_id: uuid, score, client_ts: clientTs, user_id: uuid.optional(), school_id: uuid.optional() });
const decimals2 = (n: number) => Math.abs(n * 100 - Math.round(n * 100)) < 1e-6;

/** Marks of a term that has ended are read-only for teachers. Head and owner can still correct them; the change is audited. */
const termLocked = (role: string, termEnd: string) => role === 'teacher' && termEnd < todayStr();
const termLockedMsg = (n: number) => `Term ${n} has ended, so its marks are locked. Ask the head teacher to correct them.`;

type Rejected = { client_uuid: string; error: string; status: number };

/** Validates every mark (right teacher, right class, 0..max), then upserts. The same client_uuid again changes nothing; a newer client timestamp wins. */
export async function applyMarks(req: Request, rows: z.infer<typeof row>[], strict: boolean) {
  const u = req.user!;
  const aIds = [...new Set(rows.map((r) => r.assessment_id))];
  const scope = campusScope(req);
  const assessments = new Map<string, { id: string; max_mark: number; stream_id: string; teacher_id: string | null; class_teacher_id: string | null; term_number: number; term_end: string }>();
  if (aIds.length) {
    for (const a of (await pool.query(
      `SELECT a.id, a.max_mark::float AS max_mark, ss.stream_id, ss.teacher_id, s.class_teacher_id, t.number AS term_number, t.end_date AS term_end FROM assessments a
       JOIN stream_subjects ss ON ss.id=a.stream_subject_id JOIN streams s ON s.id=ss.stream_id JOIN terms t ON t.id=a.term_id
       WHERE a.id = ANY($1::uuid[]) AND a.school_id=$2 AND ($3::uuid IS NULL OR s.campus_id=$3)`, [aIds, u.school_id, scope])).rows) assessments.set(a.id, a);
  }
  const pIds = [...new Set(rows.map((r) => r.pupil_id))];
  const pupilStream = new Map<string, string>();
  if (pIds.length) for (const p of (await pool.query('SELECT id, stream_id FROM pupils WHERE id = ANY($1::uuid[]) AND school_id=$2', [pIds, u.school_id])).rows) pupilStream.set(p.id, p.stream_id);

  const rejected: Rejected[] = [];
  const good: z.infer<typeof row>[] = [];
  for (const r of rows) {
    if ((r.user_id && r.user_id !== u.id) || (r.school_id && r.school_id !== u.school_id)) { rejected.push({ client_uuid: r.client_uuid, error: 'This was saved on the phone by another user, so it was not sent', status: 403 }); continue; }
    const a = assessments.get(r.assessment_id);
    if (!a) { rejected.push({ client_uuid: r.client_uuid, error: 'Test not found', status: 404 }); continue; }
    if (!canWriteSubject(req, a)) { rejected.push({ client_uuid: r.client_uuid, error: 'Only the subject teacher or the head teacher can enter these marks', status: 403 }); continue; }
    if (termLocked(u.role, a.term_end)) { rejected.push({ client_uuid: r.client_uuid, error: termLockedMsg(a.term_number), status: 403 }); continue; }
    if (pupilStream.get(r.pupil_id) !== a.stream_id) { rejected.push({ client_uuid: r.client_uuid, error: 'That pupil is not in this class', status: 400 }); continue; }
    if (r.score !== null && (r.score < 0 || r.score > a.max_mark || !decimals2(r.score))) {
      rejected.push({ client_uuid: r.client_uuid, error: `A mark must be between 0 and ${a.max_mark} (up to 2 decimals)`, status: 400 }); continue;
    }
    good.push(r);
  }
  if (strict && rejected.length) throw new HttpError(rejected[0].status, rejected[0].error);
  let saved = 0, skipped = 0;
  const changes: unknown[] = [];
  await tx(async (c) => {
    for (const r of good) {
      const before = (await c.query('SELECT score::float AS score FROM marks WHERE assessment_id=$1 AND pupil_id=$2', [r.assessment_id, r.pupil_id])).rows[0];
      const res = await c.query(
        `INSERT INTO marks(assessment_id, pupil_id, score, client_uuid, client_ts, entered_by) VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (assessment_id, pupil_id) DO UPDATE SET score=EXCLUDED.score, client_uuid=EXCLUDED.client_uuid, client_ts=EXCLUDED.client_ts, entered_by=EXCLUDED.entered_by, updated_at=now()
         WHERE marks.client_uuid <> EXCLUDED.client_uuid AND marks.client_ts <= EXCLUDED.client_ts RETURNING id`,
        [r.assessment_id, r.pupil_id, r.score, r.client_uuid, capTs(r.client_ts), u.id]);
      if (res.rowCount) {
        saved++;
        if (!before || before.score !== r.score) changes.push({ assessment_id: r.assessment_id, pupil_id: r.pupil_id, before: before ? before.score : undefined, after: r.score });
      } else skipped++;
    }
    if (changes.length) await audit(c, u.school_id, u.id, 'marks.save', 'marks', null, null, { saved, changed: changes.length, changes });
  });
  return { saved, skipped, rejected };
}

export function marksRoutes() {
  const r = Router();
  for (const p of ['/marks', '/stream-subjects', '/assessments']) r.use(p, requireModule('marks'));

  /** The mark-entry grid for one subject in one stream and term: tests across, pupils down. */
  r.get('/stream-subjects/:id/grid', async (req, res) => {
    const ss = await loadStreamSubject(req, uuid.parse(req.params.id));
    if (!canReadSubject(req, ss)) throw new HttpError(403, 'You do not teach this subject');
    const qt = z.object({ term_id: z.preprocess(emptyToUndef, uuid.optional()) }).parse(req.query);
    const term = await loadTerm(req.user!.school_id, qt.term_id);
    const assessments = (await pool.query(
      `SELECT id, name, kind, max_mark::float AS max_mark, weight::float AS weight FROM assessments WHERE stream_subject_id=$1 AND term_id=$2 ORDER BY created_at, name`, [ss.id, term.id])).rows;
    const pupils = (await pool.query(
      `SELECT id, admission_no, first_name, last_name FROM pupils WHERE stream_id=$1 AND status='active' ORDER BY last_name, first_name`, [ss.stream_id])).rows;
    const marks = assessments.length ? (await pool.query(
      'SELECT assessment_id, pupil_id, score::float AS score FROM marks WHERE assessment_id = ANY($1::uuid[])', [assessments.map((a) => a.id)])).rows : [];
    const cls = (await pool.query('SELECT grading_scheme_id FROM classes WHERE id=$1', [ss.class_id])).rows[0];
    const scheme = await schemeFor(pool, cls?.grading_scheme_id ?? null);
    const by = new Map(marks.map((m) => [`${m.assessment_id}|${m.pupil_id}`, m.score as number | null]));
    res.json({
      stream_subject: { id: ss.id, stream_id: ss.stream_id, subject_name: ss.subject_name, class_name: ss.class_name, stream_name: ss.stream_name, teacher_name: ss.teacher_name },
      term: { id: term.id, number: term.number, year_name: term.year_name }, can_edit: canWriteSubject(req, ss) && !termLocked(req.user!.role, term.end_date),
      locked_note: termLocked(req.user!.role, term.end_date) ? termLockedMsg(term.number) : null, assessments,
      pupils: pupils.map((p) => {
        const scores: Record<string, number | null> = {};
        for (const a of assessments) scores[a.id] = by.get(`${a.id}|${p.id}`) ?? null;
        const pct = subjectPercent(assessments.map((a) => ({ score: scores[a.id], max: a.max_mark, weight: a.weight })));
        const percent = pct === null ? null : round1(pct);
        return { id: p.id, admission_no: p.admission_no, name: `${p.first_name} ${p.last_name}`, scores, percent, grade: percent !== null && scheme ? gradeFor(scheme.bands, percent)?.grade ?? null : null };
      }),
    });
  });

  const assessBody = z.object({
    name: z.string().trim().min(1).max(60), kind: z.enum(['test', 'exam']),
    max_mark: z.number().positive().max(1000), weight: z.number().positive().max(1000),
  });
  r.post('/stream-subjects/:id/assessments', async (req, res) => {
    const ss = await loadStreamSubject(req, uuid.parse(req.params.id));
    if (!canWriteSubject(req, ss)) throw new HttpError(403, 'Only the subject teacher or the head teacher can add tests');
    const b = assessBody.extend({ term_id: z.preprocess(emptyToUndef, uuid.optional()) }).parse(req.body);
    const term = await loadTerm(req.user!.school_id, b.term_id);
    if (termLocked(req.user!.role, term.end_date)) throw new HttpError(403, termLockedMsg(term.number));
    let row;
    try {
      row = (await pool.query(
        `INSERT INTO assessments(school_id, stream_subject_id, term_id, name, kind, max_mark, weight, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         RETURNING id, name, kind, max_mark::float AS max_mark, weight::float AS weight, term_id`,
        [req.user!.school_id, ss.id, term.id, b.name, b.kind, b.max_mark, b.weight, req.user!.id])).rows[0];
    } catch (e: any) {
      if (e?.code === '23505') throw new HttpError(409, `There is already a test called ${b.name} for this subject and term`);
      throw e;
    }
    await audit(pool, req.user!.school_id, req.user!.id, 'assessment.create', 'assessment', row.id, null, row);
    res.status(201).json({ assessment: row });
  });
  r.patch('/assessments/:id', async (req, res) => {
    const id = uuid.parse(req.params.id);
    const cur = (await pool.query(`SELECT a.id, a.stream_subject_id, a.name, a.kind, a.max_mark::float AS max_mark, a.weight::float AS weight, t.number AS term_number, t.end_date AS term_end
      FROM assessments a JOIN terms t ON t.id=a.term_id WHERE a.id=$1 AND a.school_id=$2`, [id, req.user!.school_id])).rows[0];
    if (!cur) throw new HttpError(404, 'Test not found');
    const ss = await loadStreamSubject(req, cur.stream_subject_id);
    if (!canWriteSubject(req, ss)) throw new HttpError(403, 'Only the subject teacher or the head teacher can change tests');
    if (termLocked(req.user!.role, cur.term_end)) throw new HttpError(403, termLockedMsg(cur.term_number));
    const m = { ...cur, ...assessBody.partial().parse(req.body) };
    const over = (await pool.query('SELECT COUNT(*)::int AS n FROM marks WHERE assessment_id=$1 AND score > $2', [id, m.max_mark])).rows[0].n;
    if (over) throw new HttpError(409, `${over} mark(s) are higher than ${m.max_mark}. Correct them first.`);
    let row;
    try {
      row = (await pool.query(`UPDATE assessments SET name=$2, kind=$3, max_mark=$4, weight=$5 WHERE id=$1 RETURNING id, name, kind, max_mark::float AS max_mark, weight::float AS weight`,
        [id, m.name, m.kind, m.max_mark, m.weight])).rows[0];
    } catch (e: any) {
      if (e?.code === '23505') throw new HttpError(409, `There is already a test called ${m.name} for this subject and term`);
      throw e;
    }
    await audit(pool, req.user!.school_id, req.user!.id, 'assessment.update', 'assessment', id, cur, row);
    res.json({ assessment: row });
  });

  /** Save the marks of one test (strict: the whole save is refused if any row is not allowed). */
  r.post('/assessments/:id/marks', async (req, res) => {
    const id = uuid.parse(req.params.id);
    const b = z.object({ rows: z.array(z.object({ client_uuid: uuid, pupil_id: uuid, score, client_ts: clientTs })).min(1).max(MAX_BATCH) }).parse(req.body);
    res.json(await applyMarks(req, b.rows.map((x) => ({ ...x, assessment_id: id })), true));
  });
  /** Offline sync for marks: per-row results, safe to send twice. */
  r.post('/marks/sync', async (req, res) => {
    const b = z.object({ rows: z.array(row).max(MAX_BATCH) }).parse(req.body);
    res.json(await applyMarks(req, b.rows, false));
  });
  return r;
}
