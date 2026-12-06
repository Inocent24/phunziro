import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../db';
import { audit } from '../audit';
import { campusScope, requireRole } from '../auth';
import { malawiPhone } from '../phone';
import { HttpError, todayStr } from '../util';
import { dateStr, emptyToUndef, optText, tx, uuid } from '../http';
import { guardiansOf, loadPupil, PUPIL_FROM, PUPIL_SELECT, replaceGuardians, teacherStreamSql, usableStream } from '../pupils';

const guardian = z.object({
  name: z.string().trim().min(2).max(120),
  phone: malawiPhone,
  relationship: optText(40),
  is_primary: z.boolean().optional(),
  has_whatsapp: z.boolean().optional(),
  messages_opt_out: z.boolean().optional(),
});
const admissionNo = z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9\-\/]{0,19}$/, 'Admission number: letters, numbers, - or / (up to 20)');
const pupilFields = {
  first_name: z.string().trim().min(1).max(60),
  last_name: z.string().trim().min(1).max(60),
  sex: z.enum(['male', 'female']),
  date_of_birth: z.preprocess(emptyToUndef, dateStr.optional()),
  stream_id: uuid,
  notes: optText(500),
};
const writers = requireRole('owner', 'head');

async function nextAdmissionNo(schoolId: string) {
  const r = await pool.query(
    `SELECT COALESCE(MAX(admission_no::bigint), 1000) + 1 AS n FROM pupils WHERE school_id=$1 AND admission_no ~ '^[0-9]{1,12}$'`, [schoolId]);
  return String(r.rows[0].n);
}

export function pupilRoutes() {
  const r = Router();

  r.get('/pupils', async (req, res) => {
    const q = z.object({
      q: z.string().trim().max(100).optional(),
      campus_id: z.preprocess(emptyToUndef, uuid.optional()),
      class_id: z.preprocess(emptyToUndef, uuid.optional()),
      stream_id: z.preprocess(emptyToUndef, uuid.optional()),
      status: z.preprocess(emptyToUndef, z.enum(['active', 'left', 'transferred', 'graduated', 'all']).optional()),
      limit: z.coerce.number().int().min(1).max(200).default(100),
      offset: z.coerce.number().int().min(0).default(0),
    }).parse(req.query);
    const scope = campusScope(req, q.campus_id ?? null);
    const showBalance = req.user!.role !== 'teacher' && !!(await pool.query(
      `SELECT 1 FROM school_modules WHERE school_id=$1 AND module='fees' AND enabled`, [req.user!.school_id])).rowCount;
    const status = q.status ?? 'active';
    const where = `p.school_id=$1 AND ($2::uuid IS NULL OR p.campus_id=$2) AND ($3::uuid IS NULL OR s.class_id=$3) AND ($4::uuid IS NULL OR p.stream_id=$4)
      AND ($5 = 'all' OR p.status=$5)
      AND ($6::text = '' OR position(lower($6) in lower(p.first_name || ' ' || p.last_name)) > 0 OR position(lower($6) in lower(p.admission_no)) > 0)
      AND ${teacherStreamSql('$7', '$8')}`;
    const params = [req.user!.school_id, scope, q.class_id ?? null, q.stream_id ?? null, status, q.q ?? '', req.user!.role === 'teacher', req.user!.id];
    const total = (await pool.query(`SELECT COUNT(*)::int AS n FROM ${PUPIL_FROM} WHERE ${where}`, params)).rows[0].n;
    const rows = (await pool.query(
      `SELECT ${PUPIL_SELECT}, g.name AS guardian_name, g.phone AS guardian_phone
         ${showBalance ? ', (b.charges - b.paid) AS balance' : ''}
       FROM ${PUPIL_FROM}
       LEFT JOIN LATERAL (SELECT g.name, g.phone FROM pupil_guardians pg JOIN guardians g ON g.id=pg.guardian_id
                          WHERE pg.pupil_id=p.id ORDER BY pg.is_primary DESC, g.created_at LIMIT 1) g ON true
       ${showBalance ? 'LEFT JOIN pupil_balances b ON b.pupil_id = p.id' : ''}
       WHERE ${where} ORDER BY c.sort_order, p.last_name, p.first_name LIMIT ${q.limit} OFFSET ${q.offset}`, params)).rows;
    res.json({ pupils: rows, total });
  });

  r.post('/pupils', writers, async (req, res) => {
    const b = z.object({
      ...pupilFields,
      admission_no: z.preprocess(emptyToUndef, admissionNo.optional()),
      admitted_on: z.preprocess(emptyToUndef, dateStr.optional()),
      guardians: z.array(guardian).min(1, 'Add at least one guardian').max(4),
    }).parse(req.body);
    const stream = await usableStream(req, b.stream_id);
    const id = await tx(async (c) => {
      const adm = b.admission_no ?? (await nextAdmissionNo(req.user!.school_id));
      let row;
      try {
        row = (await c.query(
          `INSERT INTO pupils(school_id, campus_id, admission_no, first_name, last_name, sex, date_of_birth, stream_id, admitted_on, notes)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
          [req.user!.school_id, stream.campus_id, adm, b.first_name, b.last_name, b.sex, b.date_of_birth ?? null, b.stream_id, b.admitted_on ?? todayStr(), b.notes ?? null])).rows[0];
      } catch (e: any) {
        if (e?.code === '23505') throw new HttpError(409, `Admission number ${adm} is already used by another pupil`);
        throw e;
      }
      await replaceGuardians(c, req.user!.school_id, row.id, b.guardians);
      await audit(c, req.user!.school_id, req.user!.id, 'pupil.create', 'pupil', row.id, null, { admission_no: adm, name: `${b.first_name} ${b.last_name}`, stream_id: b.stream_id });
      return row.id;
    });
    res.status(201).json({ pupil: await loadPupil(req, id), guardians: await guardiansOf(id) });
  });

  r.get('/pupils/:id', async (req, res) => {
    const id = uuid.parse(req.params.id);
    res.json({ pupil: await loadPupil(req, id), guardians: await guardiansOf(id) });
  });

  r.patch('/pupils/:id', writers, async (req, res) => {
    const id = uuid.parse(req.params.id);
    const b = z.object({ ...pupilFields, admission_no: admissionNo, guardians: z.array(guardian).min(1).max(4) }).omit({ stream_id: true }).partial().parse(req.body);
    await tx(async (c) => {
      const cur = await loadPupil(req, id, c, true);
      const m = { ...cur, ...b };
      try {
        await c.query(
          `UPDATE pupils SET admission_no=$2, first_name=$3, last_name=$4, sex=$5, date_of_birth=$6, notes=$7 WHERE id=$1`,
          [id, m.admission_no, m.first_name, m.last_name, m.sex, m.date_of_birth ?? null, m.notes ?? null]);
      } catch (e: any) {
        if (e?.code === '23505') throw new HttpError(409, `Admission number ${m.admission_no} is already used by another pupil`);
        throw e;
      }
      if (b.guardians) await replaceGuardians(c, req.user!.school_id, id, b.guardians);
      await audit(c, req.user!.school_id, req.user!.id, 'pupil.update', 'pupil', id,
        { admission_no: cur.admission_no, first_name: cur.first_name, last_name: cur.last_name }, { ...b, guardians: b.guardians ? 'replaced' : undefined });
    });
    res.json({ pupil: await loadPupil(req, id), guardians: await guardiansOf(id) });
  });

  r.post('/pupils/:id/move', writers, async (req, res) => {
    const id = uuid.parse(req.params.id);
    const b = z.object({ stream_id: uuid }).parse(req.body);
    await tx(async (c) => {
      const cur = await loadPupil(req, id, c, true);
      const stream = await usableStream(req, b.stream_id, c);
      // the move is dated in school time (Africa/Blantyre), not in the database's time zone
      await c.query(`SELECT set_config('app.today', $1, true)`, [todayStr()]);
      await c.query('UPDATE pupils SET stream_id=$2, campus_id=$3 WHERE id=$1', [id, b.stream_id, stream.campus_id]);
      await audit(c, req.user!.school_id, req.user!.id, 'pupil.move', 'pupil', id,
        { stream_id: cur.stream_id, campus_id: cur.campus_id }, { stream_id: b.stream_id, campus_id: stream.campus_id });
    });
    res.json({ pupil: await loadPupil(req, id) });
  });

  // never deleted: a pupil who leaves keeps their record, fees and history
  r.post('/pupils/:id/status', writers, async (req, res) => {
    const id = uuid.parse(req.params.id);
    const b = z.object({ status: z.enum(['active', 'left', 'transferred', 'graduated']), left_on: z.preprocess(emptyToUndef, dateStr.optional()) }).parse(req.body);
    await tx(async (c) => {
      const cur = await loadPupil(req, id, c, true);
      const leftOn = b.status === 'active' ? null : (b.left_on ?? todayStr());
      await c.query('UPDATE pupils SET status=$2, left_on=$3 WHERE id=$1', [id, b.status, leftOn]);
      await audit(c, req.user!.school_id, req.user!.id, 'pupil.status', 'pupil', id, { status: cur.status, left_on: cur.left_on }, { status: b.status, left_on: leftOn });
    });
    res.json({ pupil: await loadPupil(req, id) });
  });

  return r;
}
