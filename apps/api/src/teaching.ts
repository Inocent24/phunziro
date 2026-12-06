import { Request } from 'express';
import { Pool, PoolClient } from 'pg';
import { pool } from './db';
import { campusScope } from './auth';
import { HttpError } from './util';

type Db = Pool | PoolClient;

export type StreamRow = { id: string; school_id: string; campus_id: string; class_id: string; name: string; class_teacher_id: string | null; class_name: string; campus_name: string };

/** A stream in the user's school and (for non-owners) campus. Otherwise 404, so other campuses stay invisible. */
export async function loadStream(req: Request, streamId: string, db: Db = pool): Promise<StreamRow> {
  const scope = campusScope(req);
  const r = await db.query(
    `SELECT s.id, s.school_id, s.campus_id, s.class_id, s.name, s.class_teacher_id, c.name AS class_name, cp.name AS campus_name
     FROM streams s JOIN classes c ON c.id=s.class_id JOIN campuses cp ON cp.id=s.campus_id
     WHERE s.id=$1 AND s.school_id=$2 AND ($3::uuid IS NULL OR s.campus_id=$3)`, [streamId, req.user!.school_id, scope]);
  if (!r.rows[0]) throw new HttpError(404, 'Class not found');
  return r.rows[0];
}

export type Access = 'admin' | 'class_teacher' | 'subject_teacher' | null;

/** What the user is to this stream: head/owner (admin), its class teacher, a teacher of one of its subjects, or nothing. */
export async function streamAccess(req: Request, stream: { id: string; class_teacher_id: string | null }, db: Db = pool): Promise<Access> {
  const u = req.user!;
  if (u.role === 'owner' || u.role === 'head') return 'admin';
  if (u.role !== 'teacher') return null;
  if (stream.class_teacher_id === u.id) return 'class_teacher';
  const r = await db.query('SELECT 1 FROM stream_subjects WHERE stream_id=$1 AND teacher_id=$2 LIMIT 1', [stream.id, u.id]);
  return r.rowCount ? 'subject_teacher' : null;
}

export async function assertStreamAccess(req: Request, streamId: string, db: Db = pool) {
  const stream = await loadStream(req, streamId, db);
  const access = await streamAccess(req, stream, db);
  if (!access) throw new HttpError(403, 'You do not teach this class');
  return { stream, access };
}

/** Streams the user may work with: head/owner within scope, a teacher only the streams they class-teach or teach a subject in. */
export async function visibleStreamIds(req: Request, campusId?: string | null, db: Db = pool): Promise<string[]> {
  const u = req.user!;
  const scope = campusScope(req, campusId ?? null);
  if (u.role === 'bursar') return [];
  const r = await db.query(
    `SELECT s.id FROM streams s WHERE s.school_id=$1 AND ($2::uuid IS NULL OR s.campus_id=$2)
       AND ($3 IN ('owner','head') OR s.class_teacher_id=$4 OR EXISTS (SELECT 1 FROM stream_subjects ss WHERE ss.stream_id=s.id AND ss.teacher_id=$4))`,
    [u.school_id, scope, u.role, u.id]);
  return r.rows.map((x) => x.id);
}

export async function currentTerm(schoolId: string, db: Db = pool) {
  return (await db.query('SELECT id, number, start_date, end_date FROM terms WHERE school_id=$1 AND is_current', [schoolId])).rows[0] ?? null;
}
export async function loadTerm(schoolId: string, termId: string | undefined | null, db: Db = pool) {
  const t = termId
    ? (await db.query('SELECT t.id, t.number, t.start_date, t.end_date, y.name AS year_name FROM terms t JOIN academic_years y ON y.id=t.academic_year_id WHERE t.id=$1 AND t.school_id=$2', [termId, schoolId])).rows[0]
    : (await db.query('SELECT t.id, t.number, t.start_date, t.end_date, y.name AS year_name FROM terms t JOIN academic_years y ON y.id=t.academic_year_id WHERE t.school_id=$1 AND t.is_current', [schoolId])).rows[0];
  if (!t) throw new HttpError(termId ? 404 : 409, termId ? 'Term not found' : 'No current term is set. Ask the owner to set one in Settings.');
  return t;
}

export type StreamSubjectRow = {
  id: string; school_id: string; stream_id: string; subject_id: string; teacher_id: string | null; subject_name: string; subject_code: string | null;
  teacher_name: string | null; class_teacher_id: string | null; campus_id: string; class_id: string; stream_name: string; class_name: string;
};
export async function loadStreamSubject(req: Request, id: string, db: Db = pool): Promise<StreamSubjectRow> {
  const scope = campusScope(req);
  const r = await db.query(
    `SELECT ss.id, ss.school_id, ss.stream_id, ss.subject_id, ss.teacher_id, sb.name AS subject_name, sb.code AS subject_code, u.full_name AS teacher_name,
            s.class_teacher_id, s.campus_id, s.class_id, s.name AS stream_name, c.name AS class_name
     FROM stream_subjects ss JOIN subjects sb ON sb.id=ss.subject_id JOIN streams s ON s.id=ss.stream_id JOIN classes c ON c.id=s.class_id
     LEFT JOIN users u ON u.id=ss.teacher_id
     WHERE ss.id=$1 AND ss.school_id=$2 AND ($3::uuid IS NULL OR s.campus_id=$3)`, [id, req.user!.school_id, scope]);
  if (!r.rows[0]) throw new HttpError(404, 'Subject not found');
  return r.rows[0];
}
/** Marks are entered by the subject teacher, or by the head/owner. The class teacher may read. */
export function canWriteSubject(req: Request, ss: { teacher_id: string | null }) {
  const u = req.user!;
  return u.role === 'owner' || u.role === 'head' || (u.role === 'teacher' && ss.teacher_id === u.id);
}
export function canReadSubject(req: Request, ss: { teacher_id: string | null; class_teacher_id: string | null }) {
  return canWriteSubject(req, ss) || (req.user!.role === 'teacher' && ss.class_teacher_id === req.user!.id);
}
