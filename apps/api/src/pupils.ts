import { Request } from 'express';
import { Pool, PoolClient } from 'pg';
import { pool } from './db';
import { assertCampus, campusScope } from './auth';
import { HttpError } from './util';

export const PUPIL_SELECT = `
  p.id, p.school_id, p.campus_id, p.admission_no, p.first_name, p.last_name, p.sex, p.date_of_birth, p.stream_id,
  p.status, p.admitted_on, p.left_on, p.notes, c.id AS class_id, c.name AS class_name, s.name AS stream_name, cp.name AS campus_name`;
export const PUPIL_FROM = `
  pupils p JOIN streams s ON s.id = p.stream_id JOIN classes c ON c.id = s.class_id JOIN campuses cp ON cp.id = p.campus_id`;

/** SQL (uses the PUPIL_FROM aliases s, p) that limits a teacher to streams they class-teach or teach a subject in. `$n` = teacher flag, `$m` = user id. */
export const teacherStreamSql = (flag: string, uid: string) =>
  `(NOT ${flag}::boolean OR s.class_teacher_id=${uid} OR EXISTS (SELECT 1 FROM stream_subjects tss WHERE tss.stream_id=s.id AND tss.teacher_id=${uid}))`;

/**
 * One pupil, only if it is in the user's school AND (for non-owners) in the user's campus. A teacher also needs to teach the pupil's
 * stream. Otherwise 404, so other campuses and classes stay invisible. `teacherScope=false` is for callers that check the stream themselves.
 */
export async function loadPupil(req: Request, id: string, db: Pool | PoolClient = pool, forUpdate = false, teacherScope = true) {
  const scope = campusScope(req);
  const r = await db.query(
    `SELECT ${PUPIL_SELECT} FROM ${PUPIL_FROM} WHERE p.id=$1 AND p.school_id=$2 AND ($3::uuid IS NULL OR p.campus_id=$3) AND ${teacherStreamSql('$4', '$5')} ${forUpdate ? 'FOR UPDATE OF p' : ''}`,
    [id, req.user!.school_id, scope, teacherScope && req.user!.role === 'teacher', req.user!.id]);
  if (!r.rows[0]) {
    // Still a 404, but a bursar or head who opens a pupil from another campus is told why, so the screen is not a dead end.
    if (scope) {
      const o = (await db.query('SELECT c.name FROM pupils p JOIN campuses c ON c.id=p.campus_id WHERE p.id=$1 AND p.school_id=$2 AND p.campus_id<>$3', [id, req.user!.school_id, scope])).rows[0];
      if (o) throw new HttpError(404, `This pupil is on the ${o.name} campus. Ask the owner.`, { code: 'other_campus', campus_name: o.name });
    }
    throw new HttpError(404, 'Pupil not found');
  }
  return r.rows[0];
}

export async function guardiansOf(pupilId: string, db: Pool | PoolClient = pool) {
  return (await db.query(
    `SELECT g.id, g.name, g.phone, g.relationship, g.has_whatsapp, g.messages_opt_out, pg.is_primary FROM pupil_guardians pg JOIN guardians g ON g.id = pg.guardian_id
     WHERE pg.pupil_id=$1 ORDER BY pg.is_primary DESC, g.created_at`, [pupilId])).rows;
}

export type GuardianInput = { name: string; phone: string; relationship?: string; is_primary?: boolean; has_whatsapp?: boolean; messages_opt_out?: boolean };

export async function replaceGuardians(c: PoolClient, schoolId: string, pupilId: string, list: GuardianInput[]) {
  const oldRows = (await c.query('SELECT g.id, g.phone, g.has_whatsapp, g.messages_opt_out FROM pupil_guardians pg JOIN guardians g ON g.id=pg.guardian_id WHERE pg.pupil_id=$1', [pupilId])).rows;
  const old = oldRows.map((r) => r.id);
  // a caller that does not mention the message flags keeps what the same phone number had before (an opt-out must never be lost by an edit)
  const prior = new Map(oldRows.map((r) => [r.phone, r]));
  await c.query('DELETE FROM pupil_guardians WHERE pupil_id=$1', [pupilId]);
  if (old.length) await c.query('DELETE FROM guardians WHERE id = ANY($1::uuid[]) AND NOT EXISTS (SELECT 1 FROM pupil_guardians x WHERE x.guardian_id = guardians.id)', [old]);
  const primaryIdx = Math.max(0, list.findIndex((g) => g.is_primary));
  for (const [i, g] of list.entries()) {
    const gid = (await c.query('INSERT INTO guardians(school_id, name, phone, relationship, has_whatsapp, messages_opt_out) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id',
      [schoolId, g.name, g.phone, g.relationship ?? null, g.has_whatsapp ?? prior.get(g.phone)?.has_whatsapp ?? false, g.messages_opt_out ?? prior.get(g.phone)?.messages_opt_out ?? false])).rows[0].id;
    await c.query('INSERT INTO pupil_guardians(pupil_id, guardian_id, is_primary) VALUES ($1,$2,$3)', [pupilId, gid, i === primaryIdx]);
  }
}

/** A stream the user may put a pupil in: same school, and (non-owner) their own campus. */
export async function usableStream(req: Request, streamId: string, db: Pool | PoolClient = pool) {
  const s = (await db.query('SELECT id, campus_id, class_id FROM streams WHERE id=$1 AND school_id=$2', [streamId, req.user!.school_id])).rows[0];
  if (!s) throw new HttpError(400, 'Stream not found');
  assertCampus(req, s.campus_id);
  return s;
}
