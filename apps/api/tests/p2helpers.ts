import bcrypt from 'bcryptjs';
import { randomUUID } from 'crypto';
import { as, PW, pool, TODAY, world } from './helpers';
import { ensureDefaults } from '../src/defaults';

export const P2 = { teacherB: '0999000007', teacherZ: '0999000006' };
export const ts = (offsetMs = 0) => new Date(Date.parse('2026-11-26T08:00:00Z') + offsetMs).toISOString();

/** World + subjects (English, Maths), a campus-1 teacher B, a campus-2 teacher, grading defaults, and Alice/Bella/Cara in Form 1 A. teacher1 class-teaches Form 1 A and teaches English; teacher B teaches Maths. */
export async function world2() {
  const w = await world();
  const hash = bcrypt.hashSync(PW, 4);
  const mk = async (phone: string, campus: string) =>
    (await pool.query(`INSERT INTO users(school_id, campus_id, full_name, phone, password_hash, role) VALUES ($1,$2,$3,$4,$5,'teacher') RETURNING id`, [w.sid, campus, `Teacher ${phone}`, phone, hash])).rows[0].id as string;
  const teacherB = await mk(P2.teacherB, w.c1);
  const teacherZ = await mk(P2.teacherZ, w.c2);
  const subj = async (name: string, n: number) => (await pool.query(`INSERT INTO subjects(school_id, name, code, sort_order) VALUES ($1,$2,$3,$4) RETURNING id`, [w.sid, name, name.slice(0, 3).toUpperCase(), n])).rows[0].id as string;
  const english = await subj('English', 1), maths = await subj('Mathematics', 2);
  const ss = async (stream: string, subject: string, teacher: string | null) =>
    (await pool.query('INSERT INTO stream_subjects(school_id, stream_id, subject_id, teacher_id) VALUES ($1,$2,$3,$4) RETURNING id', [w.sid, stream, subject, teacher])).rows[0].id as string;
  const sEng = await ss(w.streams.c1f1, english, w.users.teacher1);
  const sMat = await ss(w.streams.c1f1, maths, teacherB);
  await pool.query('UPDATE streams SET class_teacher_id=$2 WHERE id=$1', [w.streams.c1f1, w.users.teacher1]);
  await ensureDefaults(pool, w.sid);
  // classes are school-defined, so the test school chooses its own scheme and template
  await pool.query(`UPDATE classes SET grading_scheme_id=(SELECT id FROM grading_schemes WHERE school_id=$1 AND name LIKE 'Junior%'), report_template_id=(SELECT id FROM report_templates WHERE school_id=$1 AND name='Junior secondary') WHERE school_id=$1`, [w.sid]);
  const cara = (await pool.query(`INSERT INTO pupils(school_id, campus_id, admission_no, first_name, last_name, sex, stream_id, admitted_on) VALUES ($1,$2,'1003','Cara','Tester','female',$3,'2026-01-05') RETURNING id`, [w.sid, w.c1, w.streams.c1f1])).rows[0].id as string;
  return { ...w, teacherB, teacherZ, english, maths, sEng, sMat, pupils: { ...w.pupils, c: cara } };
}
export type World2 = Awaited<ReturnType<typeof world2>>;

export async function assessment(w: World2, ssId: string, name: string, max: number, weight: number, term = w.t2) {
  return (await pool.query(`INSERT INTO assessments(school_id, stream_subject_id, term_id, name, kind, max_mark, weight) VALUES ($1,$2,$3,$4,'test',$5,$6) RETURNING id`,
    [w.sid, ssId, term, name, max, weight])).rows[0].id as string;
}
export const mark = async (assessmentId: string, pupilId: string, score: number | null, who = 'x') =>
  pool.query(`INSERT INTO marks(assessment_id, pupil_id, score, client_uuid, client_ts) VALUES ($1,$2,$3,$4,now())`, [assessmentId, pupilId, score, randomUUID()]);
export { as, TODAY, randomUUID };
