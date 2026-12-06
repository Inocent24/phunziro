import { Request, Router } from 'express';
import { z } from 'zod';
import { pool } from '../db';
import { audit } from '../audit';
import { requireModule, requireRole } from '../auth';
import { HttpError } from '../util';
import { emptyToUndef, uuid } from '../http';
import { loadPupil } from '../pupils';
import { assertStreamAccess, loadStream, loadTerm } from '../teaching';
import { attendanceCounts, buildSheet, nextTerm } from '../results';
import { DEFAULT_TEMPLATES, ensureDefaults, TemplateConfig } from '../defaults';

const admins = requireRole('owner', 'head');
const isAdmin = (req: Request) => req.user!.role === 'owner' || req.user!.role === 'head';

async function schoolInfo(schoolId: string) {
  return (await pool.query('SELECT id, name, motto, term_label, class_label, hold_reports_until_fees_cleared FROM schools WHERE id=$1', [schoolId])).rows[0];
}
async function feesOn(schoolId: string) {
  return !!(await pool.query(`SELECT 1 FROM school_modules WHERE school_id=$1 AND module='fees' AND enabled`, [schoolId])).rowCount;
}
async function templateFor(schoolId: string, templateId: string | null): Promise<{ id: string | null; name: string; config: TemplateConfig }> {
  const t = templateId ? (await pool.query('SELECT id, name, config FROM report_templates WHERE id=$1 AND school_id=$2', [templateId, schoolId])).rows[0] : null;
  return t ?? { id: null, name: 'Default', config: DEFAULT_TEMPLATES[1].config };
}

/** The class a pupil was in during a term (from the stream history), or null when they were in none. */
async function streamInTerm(pupilId: string, term: { id: string; start_date: string; end_date: string }) {
  // when a pupil was moved during the term, prefer the class their marks were entered in
  const r = (await pool.query(
    `SELECT h.stream_id FROM pupil_stream_history h WHERE h.pupil_id=$1 AND h.started_on <= $3 AND (h.ended_on IS NULL OR h.ended_on >= $2)
     ORDER BY EXISTS (SELECT 1 FROM marks m JOIN assessments a ON a.id=m.assessment_id JOIN stream_subjects ss ON ss.id=a.stream_subject_id
                      WHERE m.pupil_id=h.pupil_id AND a.term_id=$4 AND ss.stream_id=h.stream_id) DESC, h.started_on DESC LIMIT 1`,
    [pupilId, term.start_date, term.end_date, term.id])).rows[0];
  return r?.stream_id as string | undefined;
}

export function reportRoutes() {
  const r = Router();
  for (const p of ['/results', '/report-cards', '/report-comments']) r.use(p, requireModule('marks'));

  // ---- results sheet ----
  r.get('/results', async (req, res) => {
    const q = z.object({ stream_id: uuid, term_id: z.preprocess(emptyToUndef, uuid.optional()) }).parse(req.query);
    const { stream, access } = await assertStreamAccess(req, q.stream_id);
    const term = await loadTerm(req.user!.school_id, q.term_id);
    const sheet = await buildSheet(pool, req.user!.school_id, stream.id, term.id);
    const comments = (await pool.query('SELECT pupil_id, class_teacher_comment, head_comment FROM report_comments WHERE term_id=$1 AND pupil_id = ANY($2::uuid[])',
      [term.id, sheet.pupils.map((p) => p.id)])).rows;
    const by = new Map(comments.map((c) => [c.pupil_id, c]));
    const school = await schoolInfo(req.user!.school_id);
    // the same report-card hold applies here: for non-admins, a pupil with unpaid fees shows no marks, grade or position
    const held = isAdmin(req) || !school.hold_reports_until_fees_cleared || !(await feesOn(req.user!.school_id))
      ? new Set<string>()
      : new Set((await pool.query('SELECT pupil_id FROM pupil_balances WHERE pupil_id = ANY($1::uuid[]) AND charges - paid > 0', [sheet.pupils.map((p) => p.id)])).rows.map((x) => x.pupil_id as string));
    res.json({
      ...sheet, labels: { term: school.term_label, class: school.class_label },
      can_comment_class_teacher: access === 'class_teacher', can_comment_head: isAdmin(req),
      pupils: sheet.pupils.map((p) => held.has(p.id)
        ? { id: p.id, admission_no: p.admission_no, name: p.name, status: p.status, held: true, subjects: {}, total: null, average: null, points: null, position: null,
            prev_average: null, change: null, attendance: p.attendance, class_teacher_comment: null, head_comment: null }
        : { ...p, held: false, class_teacher_comment: by.get(p.id)?.class_teacher_comment ?? null, head_comment: by.get(p.id)?.head_comment ?? null }),
    });
  });

  // ---- comments ----
  r.put('/report-comments', async (req, res) => {
    const b = z.object({
      pupil_id: uuid, term_id: uuid,
      class_teacher_comment: z.string().trim().max(400).optional(), head_comment: z.string().trim().max(400).optional(),
    }).parse(req.body);
    const pupil = await loadPupil(req, b.pupil_id);
    await loadTerm(req.user!.school_id, b.term_id);
    const stream = await loadStream(req, pupil.stream_id);
    if (b.class_teacher_comment !== undefined && stream.class_teacher_id !== req.user!.id) throw new HttpError(403, 'Only the class teacher writes the class teacher\'s comment');
    if (b.head_comment !== undefined && !isAdmin(req)) throw new HttpError(403, 'Only the head teacher or owner writes the head teacher\'s comment');
    if (b.class_teacher_comment === undefined && b.head_comment === undefined) throw new HttpError(400, 'Nothing to save');
    const cur = (await pool.query('SELECT class_teacher_comment, head_comment FROM report_comments WHERE pupil_id=$1 AND term_id=$2', [b.pupil_id, b.term_id])).rows[0] ?? null;
    const ct = b.class_teacher_comment !== undefined ? (b.class_teacher_comment || null) : cur?.class_teacher_comment ?? null;
    const hd = b.head_comment !== undefined ? (b.head_comment || null) : cur?.head_comment ?? null;
    await pool.query(
      `INSERT INTO report_comments(school_id, pupil_id, term_id, class_teacher_comment, head_comment) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (pupil_id, term_id) DO UPDATE SET class_teacher_comment=$4, head_comment=$5, updated_at=now()`,
      [req.user!.school_id, b.pupil_id, b.term_id, ct, hd]);
    await audit(pool, req.user!.school_id, req.user!.id, 'report_comment.save', 'pupil', b.pupil_id, cur, { term_id: b.term_id, class_teacher_comment: ct, head_comment: hd });
    res.json({ class_teacher_comment: ct, head_comment: hd });
  });

  // ---- report cards: one pupil, or the whole stream to print ----
  r.get('/report-cards', async (req, res) => {
    const q = z.object({ stream_id: z.preprocess(emptyToUndef, uuid.optional()), pupil_id: z.preprocess(emptyToUndef, uuid.optional()), term_id: z.preprocess(emptyToUndef, uuid.optional()) }).parse(req.query);
    if (!q.stream_id && !q.pupil_id) throw new HttpError(400, 'Choose a class or a pupil');
    const sid = req.user!.school_id;
    const term = await loadTerm(sid, q.term_id);
    let streamId = q.stream_id;
    if (!streamId) {
      const p = await loadPupil(req, q.pupil_id!, pool, false, false); // the stream check below decides what a teacher may see
      streamId = (await streamInTerm(p.id, term)) ?? p.stream_id;
    }
    const { stream } = await assertStreamAccess(req, streamId!);
    await ensureDefaults(pool, sid);
    const sheet = await buildSheet(pool, sid, stream.id, term.id);
    const school = await schoolInfo(sid);
    const template = await templateFor(sid, sheet.stream.report_template_id);
    const next = await nextTerm(pool, sid, term.id);
    const comments = new Map((await pool.query('SELECT pupil_id, class_teacher_comment, head_comment FROM report_comments WHERE term_id=$1', [term.id])).rows.map((c) => [c.pupil_id, c]));
    const pupilRows = q.pupil_id ? sheet.pupils.filter((p) => p.id === q.pupil_id) : sheet.pupils;
    if (q.pupil_id && !pupilRows.length) throw new HttpError(404, 'That pupil has no report in this class and term');
    const admin = isAdmin(req);
    const balances = new Map<string, number>();
    if (await feesOn(sid)) {
      for (const b of (await pool.query('SELECT pupil_id, (charges - paid)::bigint AS balance FROM pupil_balances WHERE pupil_id = ANY($1::uuid[])', [pupilRows.map((p) => p.id)])).rows) balances.set(b.pupil_id, Number(b.balance));
    }
    const holdOn = !!school.hold_reports_until_fees_cleared;
    const cards = [];
    for (const p of pupilRows) {
      const balance = balances.get(p.id) ?? 0;
      const held = holdOn && balance > 0;
      if (held && !admin) { cards.push({ pupil_id: p.id, name: p.name, admission_no: p.admission_no, held: true, held_amount: balance }); continue; }
      if (held) {
        await audit(pool, sid, req.user!.id, 'report.hold_override', 'pupil', p.id, null, { term_id: term.id, balance, note: 'Report card shown although fees are outstanding' });
      }
      cards.push({
        pupil_id: p.id, name: p.name, admission_no: p.admission_no, held: false, override: held, held_amount: held ? balance : 0,
        subjects: p.subjects, total: p.total, average: p.average, points: p.points, position: p.position, prev_average: p.prev_average, change: p.change, attendance: p.attendance,
        class_teacher_comment: comments.get(p.id)?.class_teacher_comment ?? null, head_comment: comments.get(p.id)?.head_comment ?? null,
        fee_balance: admin && template.config.show_fee_balance ? balance : null,
      });
    }
    res.json({
      school: { name: school.name, motto: school.motto, term_label: school.term_label, class_label: school.class_label },
      template, term: sheet.term, next_term_start: next?.start_date ?? null, stream: sheet.stream, scheme: sheet.scheme, subjects: sheet.subjects,
      ranked: sheet.ranked, class_size: sheet.pupils.length, class_mean: sheet.class_mean, cards,
    });
  });

  // ---- printable leaving papers (head and owner) ----
  async function termSummaries(pupilId: string) {
    const sid = (await pool.query('SELECT school_id FROM pupils WHERE id=$1', [pupilId])).rows[0].school_id as string;
    const terms = (await pool.query(
      'SELECT t.id, t.number, t.start_date, t.end_date, y.name AS year_name FROM terms t JOIN academic_years y ON y.id=t.academic_year_id WHERE t.school_id=$1 ORDER BY t.start_date', [sid])).rows;
    const out = [];
    for (const t of terms) {
      const streamId = await streamInTerm(pupilId, t);
      if (!streamId) continue;
      const st = (await pool.query('SELECT s.name, c.name AS class_name FROM streams s JOIN classes c ON c.id=s.class_id WHERE s.id=$1', [streamId])).rows[0];
      const sheet = await buildSheet(pool, sid, streamId, t.id);
      const row = sheet.pupils.find((p) => p.id === pupilId);
      const att = (await attendanceCounts(pool, [pupilId], t.start_date, t.end_date)).get(pupilId) ?? null;
      const fees = (await pool.query(
        `SELECT COALESCE((SELECT SUM(bl.amount) FROM bills b JOIN bill_lines bl ON bl.bill_id=b.id WHERE b.pupil_id=$1 AND b.term_id=$2 AND bl.kind <> 'arrears'),0)::bigint AS billed,
                COALESCE((SELECT SUM(amount) FROM payments WHERE pupil_id=$1 AND term_id=$2 AND voided_at IS NULL),0)::bigint AS paid`, [pupilId, t.id])).rows[0];
      const hasResult = !!row && row.average !== null;
      if (!hasResult && !att && Number(fees.billed) === 0 && Number(fees.paid) === 0) continue;
      out.push({
        term: { id: t.id, number: t.number, year_name: t.year_name }, class_name: st.class_name, stream_name: st.name,
        average: row?.average ?? null, points: row?.points ?? null, position: row?.position ?? null, ranked: sheet.ranked, class_size: sheet.pupils.length,
        subjects: row ? sheet.subjects.filter((s) => row.subjects[s.id]).map((s) => ({ name: s.name, percent: row.subjects[s.id].percent, grade: row.subjects[s.id].grade })) : [],
        attendance_percent: att?.percent ?? null, billed: Number(fees.billed), paid: Number(fees.paid),
      });
    }
    return out;
  }

  r.get('/pupils/:id/history', admins, async (req, res) => {
    const pupil = await loadPupil(req, uuid.parse(req.params.id));
    const school = await schoolInfo(req.user!.school_id);
    res.json({ school: { name: school.name, motto: school.motto, term_label: school.term_label, class_label: school.class_label }, pupil, terms: await termSummaries(pupil.id) });
  });

  r.get('/pupils/:id/transfer-letter', admins, async (req, res) => {
    const pupil = await loadPupil(req, uuid.parse(req.params.id));
    if (pupil.status !== 'left' && pupil.status !== 'transferred') throw new HttpError(409, 'A transfer letter is for a pupil marked as left or transferred');
    const school = await schoolInfo(req.user!.school_id);
    const terms = await termSummaries(pupil.id);
    const latest = [...terms].reverse().find((t) => t.average !== null) ?? null;
    const all = (await pool.query(
      `SELECT status, COUNT(*)::int AS n FROM attendance WHERE pupil_id=$1 GROUP BY status`, [pupil.id])).rows;
    const c = { present: 0, late: 0, absent: 0, excused: 0 } as Record<string, number>;
    for (const a of all) c[a.status] = a.n;
    const days = c.present + c.late + c.absent + c.excused;
    const bal = (await pool.query('SELECT (charges - paid)::bigint AS balance FROM pupil_balances WHERE pupil_id=$1', [pupil.id])).rows[0];
    res.json({
      school: { name: school.name, motto: school.motto, term_label: school.term_label, class_label: school.class_label }, pupil,
      attendance_percent: days ? Math.round(((c.present + c.late) / days) * 1000) / 10 : null, attendance_days: days,
      fee_balance: Number(bal?.balance ?? 0), latest_results: latest,
    });
  });
  return r;
}
