import { Request, Router } from 'express';
import { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import { pool } from '../db';
import { audit } from '../audit';
import { campusScope, requireModule } from '../auth';
import { HttpError, addDays, todayStr } from '../util';
import { dateStr, emptyToUndef, tx, uuid } from '../http';
import { nowMs } from '../clock';
import { attendanceCounts } from '../results';
import { loadPupil } from '../pupils';
import { queueAbsenceAlerts } from '../messages/service';
import { assertStreamAccess, loadTerm, streamAccess, visibleStreamIds } from '../teaching';

const STATUS = ['present', 'absent', 'late', 'excused'] as const;
const clientTs = z.string().datetime({ offset: true });
// user_id and school_id: who the phone says queued the row. A row queued by someone else is refused, never saved under this session.
const row = z.object({ client_uuid: uuid, pupil_id: uuid, date: dateStr, status: z.enum(STATUS), client_ts: clientTs, user_id: uuid.optional(), school_id: uuid.optional() });
const MAX_BATCH = 500;

/** A phone's clock can be wrong. A timestamp from the future would win every later edit, so it is capped at the server time. */
export const capTs = (iso: string) => new Date(Math.min(new Date(iso).getTime(), nowMs())).toISOString();

/** The date rule: nobody saves a register for a future day; a teacher may edit today and yesterday; head and owner any past day. */
export function dateError(role: string, date: string): string | null {
  const today = todayStr();
  if (date > today) return 'A register cannot be saved for a future date';
  if (role === 'teacher' && date < addDays(today, -1)) return 'Teachers can only change today and yesterday. Ask the head teacher to correct older days.';
  return null;
}

/** A term that has ended is closed for teachers: head and owner can still correct it (every change is audited). */
export async function endedTermError(schoolId: string, role: string, date: string, db: Pool | PoolClient = pool): Promise<string | null> {
  if (role !== 'teacher') return null;
  const t = (await db.query('SELECT number FROM terms WHERE school_id=$1 AND start_date <= $2 AND end_date >= $2 AND end_date < $3 LIMIT 1', [schoolId, date, todayStr()])).rows[0];
  return t ? `Term ${t.number} has ended, so its registers are closed. Ask the head teacher to correct it.` : null;
}

type Rejected = { client_uuid: string; error: string; status: number };

/** Validates every row, then upserts the good ones. Same client_uuid again changes nothing; a newer client timestamp wins. */
export async function applyAttendance(req: Request, rows: z.infer<typeof row>[], strict: boolean) {
  const u = req.user!;
  const ids = [...new Set(rows.map((r) => r.pupil_id))];
  const pupils = new Map<string, { id: string; stream_id: string }>();
  if (ids.length) {
    const scope = campusScope(req);
    for (const p of (await pool.query('SELECT id, stream_id FROM pupils WHERE id = ANY($1::uuid[]) AND school_id=$2 AND ($3::uuid IS NULL OR campus_id=$3)', [ids, u.school_id, scope])).rows) pupils.set(p.id, p);
  }
  const streamOk = new Map<string, boolean>();
  const rejected: Rejected[] = [];
  const good: (z.infer<typeof row> & { stream_id: string })[] = [];
  for (const r of rows) {
    if ((r.user_id && r.user_id !== u.id) || (r.school_id && r.school_id !== u.school_id)) { rejected.push({ client_uuid: r.client_uuid, error: 'This was saved on the phone by another user, so it was not sent', status: 403 }); continue; }
    const p = pupils.get(r.pupil_id);
    if (!p) { rejected.push({ client_uuid: r.client_uuid, error: 'Pupil not found', status: 404 }); continue; }
    if (!streamOk.has(p.stream_id)) {
      const s = (await pool.query('SELECT id, class_teacher_id FROM streams WHERE id=$1', [p.stream_id])).rows[0];
      streamOk.set(p.stream_id, !!(await streamAccess(req, s)));
    }
    if (!streamOk.get(p.stream_id)) { rejected.push({ client_uuid: r.client_uuid, error: 'You do not take the register for this class', status: 403 }); continue; }
    const de = dateError(u.role, r.date) ?? (await endedTermError(u.school_id, u.role, r.date));
    if (de) { rejected.push({ client_uuid: r.client_uuid, error: de, status: 403 }); continue; }
    good.push({ ...r, stream_id: p.stream_id });
  }
  if (strict && rejected.length) throw new HttpError(rejected[0].status, rejected[0].error);
  let saved = 0, skipped = 0;
  const changes: unknown[] = [];
  const absent = new Map<string, string[]>(); // date -> pupils saved as absent in this request
  await tx(async (c) => {
    for (const r of good) {
      const before = (await c.query('SELECT status FROM attendance WHERE pupil_id=$1 AND date=$2', [r.pupil_id, r.date])).rows[0]?.status ?? null;
      const res = await c.query(
        `INSERT INTO attendance(school_id, pupil_id, stream_id, date, status, client_uuid, client_ts, marked_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         ON CONFLICT (pupil_id, date) DO UPDATE SET status=EXCLUDED.status, stream_id=EXCLUDED.stream_id, client_uuid=EXCLUDED.client_uuid,
           client_ts=EXCLUDED.client_ts, marked_by=EXCLUDED.marked_by, updated_at=now()
         WHERE attendance.client_uuid <> EXCLUDED.client_uuid AND attendance.client_ts <= EXCLUDED.client_ts
         RETURNING id`,
        [u.school_id, r.pupil_id, r.stream_id, r.date, r.status, r.client_uuid, capTs(r.client_ts), u.id]);
      if (res.rowCount) {
        saved++;
        if (r.status === 'absent') absent.set(r.date, [...(absent.get(r.date) ?? []), r.pupil_id]);
        if (before !== r.status) changes.push({ pupil_id: r.pupil_id, date: r.date, before, after: r.status });
      } else skipped++;
    }
    if (changes.length) {
      await audit(c, u.school_id, u.id, 'attendance.save', 'attendance', null, null, { saved, changed: changes.length, changes });
    }
  });
  // after the register is committed; only for today, once per pupil per day, and never able to fail the save
  for (const [date, ids] of absent) await queueAbsenceAlerts(u.school_id, ids, date, u.id);
  return { saved, skipped, rejected };
}

export function attendanceRoutes() {
  const r = Router();
  r.use('/attendance', requireModule('attendance'));
  r.use('/pupils/:id/attendance', requireModule('attendance'));

  /** The register for one stream and day: every active pupil, with the saved status (or none yet). */
  r.get('/attendance/register', async (req, res) => {
    const q = z.object({ stream_id: uuid, date: z.preprocess(emptyToUndef, dateStr.optional()) }).parse(req.query);
    const { stream } = await assertStreamAccess(req, q.stream_id);
    const date = q.date ?? todayStr();
    const editNote = dateError(req.user!.role, date) ?? (await endedTermError(req.user!.school_id, req.user!.role, date));
    const pupils = (await pool.query(
      `SELECT p.id, p.admission_no, p.first_name, p.last_name, p.sex, a.status FROM pupils p
       LEFT JOIN attendance a ON a.pupil_id=p.id AND a.date=$2
       WHERE p.stream_id=$1 AND p.status='active' ORDER BY p.last_name, p.first_name`, [stream.id, date])).rows;
    res.json({
      stream: { id: stream.id, name: stream.name, class_name: stream.class_name, campus_name: stream.campus_name },
      date, today: todayStr(), can_edit: !editNote, edit_note: editNote,
      taken: pupils.some((p) => p.status), pupils,
    });
  });

  r.post('/attendance', async (req, res) => {
    const b = z.object({
      stream_id: uuid, date: dateStr,
      rows: z.array(z.object({ client_uuid: uuid, pupil_id: uuid, status: z.enum(STATUS), client_ts: clientTs })).min(1).max(MAX_BATCH),
    }).parse(req.body);
    const { stream } = await assertStreamAccess(req, b.stream_id);
    const pids = (await pool.query('SELECT id FROM pupils WHERE stream_id=$1', [stream.id])).rows.map((x) => x.id);
    if (b.rows.some((x) => !pids.includes(x.pupil_id))) throw new HttpError(400, 'A pupil in the list is not in this class');
    const out = await applyAttendance(req, b.rows.map((x) => ({ ...x, date: b.date })), true);
    res.json(out);
  });

  /** Offline sync: a batch of queued rows, possibly several classes and days. Per-row results; safe to send twice. */
  r.post('/attendance/sync', async (req, res) => {
    const b = z.object({ rows: z.array(row).max(MAX_BATCH) }).parse(req.body);
    res.json(await applyAttendance(req, b.rows, false));
  });

  /** Who is away on a day, by stream. Streams whose register was not taken are listed too. */
  r.get('/attendance/absences', async (req, res) => {
    const q = z.object({ date: z.preprocess(emptyToUndef, dateStr.optional()), campus_id: z.preprocess(emptyToUndef, uuid.optional()) }).parse(req.query);
    const date = q.date ?? todayStr();
    const ids = await visibleStreamIds(req, q.campus_id);
    const rows = ids.length ? (await pool.query(
      `SELECT s.id AS stream_id, s.name AS stream_name, c.name AS class_name, c.sort_order, cp.name AS campus_name,
         (SELECT COUNT(*)::int FROM pupils p WHERE p.stream_id=s.id AND p.status='active') AS total,
         (SELECT COUNT(*)::int FROM attendance a WHERE a.stream_id=s.id AND a.date=$2) AS registered
       FROM streams s JOIN classes c ON c.id=s.class_id JOIN campuses cp ON cp.id=s.campus_id WHERE s.id = ANY($1::uuid[]) ORDER BY cp.name, c.sort_order, s.name`, [ids, date])).rows : [];
    const away = ids.length ? (await pool.query(
      `SELECT a.stream_id, p.id AS pupil_id, p.first_name, p.last_name, a.status FROM attendance a JOIN pupils p ON p.id=a.pupil_id
       WHERE a.stream_id = ANY($1::uuid[]) AND a.date=$2 AND a.status <> 'present' ORDER BY p.last_name, p.first_name`, [ids, date])).rows : [];
    const streams = rows.map((s) => ({ ...s, taken: s.registered > 0, away: away.filter((a) => a.stream_id === s.stream_id).map((a) => ({ pupil_id: a.pupil_id, name: `${a.first_name} ${a.last_name}`, status: a.status })) }));
    res.json({ date, streams, absent_total: away.filter((a) => a.status === 'absent').length, not_taken: streams.filter((s) => !s.taken).length });
  });

  /** Pupils whose attendance this term is below the threshold (default 90%). */
  r.get('/attendance/pattern', async (req, res) => {
    const q = z.object({
      threshold: z.coerce.number().min(1).max(100).default(90), term_id: z.preprocess(emptyToUndef, uuid.optional()),
      campus_id: z.preprocess(emptyToUndef, uuid.optional()), min_days: z.coerce.number().int().min(1).max(100).default(5),
    }).parse(req.query);
    const term = await loadTerm(req.user!.school_id, q.term_id);
    const ids = await visibleStreamIds(req, q.campus_id);
    const pupils = ids.length ? (await pool.query(
      `SELECT p.id, p.first_name, p.last_name, p.admission_no, c.name AS class_name, s.name AS stream_name, s.id AS stream_id
       FROM pupils p JOIN streams s ON s.id=p.stream_id JOIN classes c ON c.id=s.class_id WHERE p.stream_id = ANY($1::uuid[]) AND p.status='active'`, [ids])).rows : [];
    const counts = await attendanceCounts(pool, pupils.map((p) => p.id), term.start_date, term.end_date);
    const list = pupils.map((p) => ({ p, c: counts.get(p.id) })).filter((x) => x.c && x.c.percent !== null && x.c.percent < q.threshold
      && x.c.present + x.c.late + x.c.absent + x.c.excused >= q.min_days)
      .sort((a, b) => a.c!.percent! - b.c!.percent!)
      .map(({ p, c }) => ({ pupil_id: p.id, name: `${p.first_name} ${p.last_name}`, admission_no: p.admission_no, class_name: p.class_name, stream_name: p.stream_name,
        percent: c!.percent, absent: c!.absent, late: c!.late, excused: c!.excused, days: c!.present + c!.late + c!.absent + c!.excused }));
    res.json({ term: { id: term.id, number: term.number, year_name: term.year_name }, threshold: q.threshold, pupils: list });
  });

  /** One pupil's attendance for a term (shown on the profile). */
  r.get('/pupils/:id/attendance', async (req, res) => {
    const pupil = await loadPupil(req, uuid.parse(req.params.id));
    const q = z.object({ term_id: z.preprocess(emptyToUndef, uuid.optional()) }).parse(req.query);
    const term = await loadTerm(req.user!.school_id, q.term_id);
    const c = (await attendanceCounts(pool, [pupil.id], term.start_date, term.end_date)).get(pupil.id) ?? { present: 0, late: 0, absent: 0, excused: 0, percent: null };
    const missed = (await pool.query(
      `SELECT date, status FROM attendance WHERE pupil_id=$1 AND date BETWEEN $2 AND $3 AND status <> 'present' ORDER BY date DESC LIMIT 15`, [pupil.id, term.start_date, term.end_date])).rows;
    res.json({ term: { id: term.id, number: term.number, year_name: term.year_name }, ...c, days: c.present + c.late + c.absent + c.excused, missed });
  });
  return r;
}
