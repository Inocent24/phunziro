import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import { PoolClient } from 'pg';
import { DEFAULT_SCHEMES, DEFAULT_TEMPLATES, ensureDefaults } from './defaults';
import { addDays, todayStr } from './util';

// DEMO DATA ONLY: every name and number here is invented. Additive and safe to run again (it skips when the school already has subjects).
const SUBJECTS: [string, string][] = [
  ['English', 'ENG'], ['Chichewa', 'CHI'], ['Mathematics', 'MAT'], ['Biology', 'BIO'], ['Physical Science', 'PSC'],
  ['Agriculture', 'AGR'], ['Geography', 'GEO'], ['History', 'HIS'], ['Social Studies', 'SOS'], ['Life Skills', 'LSK'],
];
const CT_COMMENTS = ['Works hard and takes part well in class.', 'Can do better with more revision at home.', 'A pleasure to teach. Keep it up.', 'Needs to hand in homework on time.', 'Good improvement this term.', 'Quiet but careful. Should ask more questions.'];
const HEAD_COMMENTS = ['Well done. Keep working hard.', 'Satisfactory. More effort is needed.', 'An excellent term. Congratulations.'];

const hash = (s: string) => { let h = 2166136261; for (const ch of s) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; };
const rnd = (s: string) => (hash(s) % 10000) / 10000; // deterministic 0..1

export async function seedPhase2(c: PoolClient, schoolId: string, log: (m: string) => void = console.log): Promise<string[]> {
  const sid = schoolId;
  if ((await c.query('SELECT 1 FROM subjects WHERE school_id=$1 LIMIT 1', [sid])).rowCount) { log('Phase 2 demo data already present; skipped.'); return []; }
  const today = todayStr();
  const creds: string[] = [];

  for (const m of ['attendance', 'marks']) {
    await c.query('INSERT INTO school_modules(school_id, module, enabled) VALUES ($1,$2,true) ON CONFLICT (school_id, module) DO UPDATE SET enabled=true', [sid, m]);
  }
  await ensureDefaults(c, sid);

  const subj: string[] = [];
  for (const [i, [name, code]] of SUBJECTS.entries()) {
    subj.push((await c.query(`INSERT INTO subjects(school_id, name, code, level, sort_order) VALUES ($1,$2,$3,'secondary',$4) RETURNING id`, [sid, name, code, i + 1])).rows[0].id);
  }
  // The seed's own classes: Forms 1-2 junior scheme and template, Forms 3-4 senior (a school with other classes chooses its own in Settings)
  for (const [cls, key] of [['Form 1', 'jce'], ['Form 2', 'jce'], ['Form 3', 'msce'], ['Form 4', 'msce']] as const) {
    const sch = DEFAULT_SCHEMES.find((x) => x.key === key)!.name, tpl = DEFAULT_TEMPLATES.find((x) => x.key === key)!.name;
    await c.query(
      `UPDATE classes SET grading_scheme_id=(SELECT id FROM grading_schemes WHERE school_id=$1 AND name=$3), report_template_id=(SELECT id FROM report_templates WHERE school_id=$1 AND name=$4)
       WHERE school_id=$1 AND name=$2`, [sid, cls, sch, tpl]);
  }
  // English is compulsory in the best six for the senior scheme (check this with the school)
  await c.query(`UPDATE grading_schemes SET compulsory_subject_id=$2 WHERE school_id=$1 AND ranking_method='best_six_points'`, [sid, subj[0]]);

  const campuses = (await c.query('SELECT id, name FROM campuses WHERE school_id=$1', [sid])).rows;
  const campusId = (n: string) => campuses.find((x) => x.name === n)?.id as string | undefined;
  const owner = (await c.query(`SELECT id FROM users WHERE school_id=$1 AND role='owner' ORDER BY created_at LIMIT 1`, [sid])).rows[0]?.id as string | null;
  const head = (await c.query(`SELECT id, campus_id FROM users WHERE school_id=$1 AND role='head' ORDER BY created_at LIMIT 1`, [sid])).rows[0];

  // teachers
  const teacherId: Record<string, string> = {};
  const t0 = (await c.query(`SELECT id FROM users WHERE school_id=$1 AND role='teacher' AND full_name='Demo Teacher Blantyre'`, [sid])).rows[0];
  if (t0) teacherId.t0 = t0.id;
  const newTeachers: [string, string, string, string][] = [
    ['science', 'Demo Teacher Science', '0999000106', 'Blantyre'], ['languages', 'Demo Teacher Languages', '0999000107', 'Blantyre'],
    ['humanities', 'Demo Teacher Humanities', '0999000108', 'Blantyre'], ['zomba', 'Demo Teacher Zomba', '0999000109', 'Zomba'],
  ];
  for (const [key, name, phone, campus] of newTeachers) {
    const cid = campusId(campus);
    if (!cid) continue;
    const password = crypto.randomBytes(9).toString('base64url');
    teacherId[key] = (await c.query('INSERT INTO users(school_id, campus_id, full_name, phone, password_hash, role, is_demo) VALUES ($1,$2,$3,$4,$5,$6,true) RETURNING id',
      [sid, cid, name, phone, bcrypt.hashSync(password, 10), 'teacher'])).rows[0].id;
    creds.push(`| ${name} | teacher | ${campus} | ${phone} | ${password} |`);
  }

  const streams = (await c.query(
    `SELECT s.id, s.name, s.campus_id, cp.name AS campus_name, c.name AS class_name, c.sort_order FROM streams s JOIN classes c ON c.id=s.class_id
     JOIN campuses cp ON cp.id=s.campus_id WHERE s.school_id=$1 ORDER BY cp.name, c.sort_order, s.name`, [sid])).rows;

  // who teaches what
  const teacherOf = (st: typeof streams[0], si: number): string | null => {
    if (st.campus_name === 'Zomba') return teacherId.zomba ?? null;
    if (st.campus_name !== 'Blantyre') return null;
    const f1a = st.class_name === 'Form 1' && st.name === 'A';
    return [
      f1a ? teacherId.t0 : teacherId.languages, teacherId.languages, f1a ? teacherId.t0 : teacherId.humanities,
      teacherId.science, teacherId.science, teacherId.science, teacherId.humanities, teacherId.humanities, teacherId.humanities, teacherId.humanities,
    ][si] ?? null;
  };
  const classTeacher = (st: typeof streams[0]): string | null => {
    const key = `${st.campus_name}|${st.class_name}|${st.name}`;
    return ({
      'Blantyre|Form 1|A': teacherId.t0, 'Blantyre|Form 2|A': teacherId.science, 'Blantyre|Form 3|A': teacherId.languages,
      'Blantyre|Form 1|B': teacherId.humanities, 'Blantyre|Form 4|A': teacherId.humanities, 'Zomba|Form 1|A': teacherId.zomba,
    } as Record<string, string | undefined>)[key] ?? null;
  };
  const ssRows: { id: string; stream_id: string; teacher_id: string | null; subject_idx: number }[] = [];
  for (const st of streams) {
    const ct = classTeacher(st);
    if (ct) await c.query('UPDATE streams SET class_teacher_id=$2 WHERE id=$1', [st.id, ct]);
    for (const [si, subjectId] of subj.entries()) {
      const teacher = teacherOf(st, si);
      const id = (await c.query('INSERT INTO stream_subjects(school_id, stream_id, subject_id, teacher_id) VALUES ($1,$2,$3,$4) RETURNING id', [sid, st.id, subjectId, teacher])).rows[0].id;
      ssRows.push({ id, stream_id: st.id, teacher_id: teacher, subject_idx: si });
    }
  }

  // assessments
  const terms = (await c.query('SELECT id, number, start_date FROM terms WHERE school_id=$1 ORDER BY start_date', [sid])).rows;
  const term1 = terms.find((t) => t.number === 1), term2 = terms.find((t) => t.is_current) ?? terms.find((t) => t.number === 2);
  const plan: [string, string, number, number, any][] = [];
  if (term1) plan.push(['Test 1', 'test', 20, 20, term1], ['Test 2', 'test', 30, 20, term1], ['Exam', 'exam', 100, 60, term1]);
  if (term2) plan.push(['Test 1', 'test', 20, 20, term2]);
  const assess: { id: string; ss: typeof ssRows[0]; max: number; kind: string; termIdx: number }[] = [];
  for (const ss of ssRows) {
    for (const [name, kind, max, weight, term] of plan) {
      const id = (await c.query(
        `INSERT INTO assessments(school_id, stream_subject_id, term_id, name, kind, max_mark, weight, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        [sid, ss.id, term.id, name, kind, max, weight, ss.teacher_id ?? owner])).rows[0].id;
      assess.push({ id, ss, max, kind, termIdx: term === term1 ? 1 : 2 });
    }
  }

  // marks: each pupil has an ability, each subject a difficulty, each test some noise; a few pupils missed a test (blank)
  const pupils = (await c.query(`SELECT id, stream_id, admission_no FROM pupils WHERE school_id=$1 AND status='active'`, [sid])).rows;
  const byStream = new Map<string, typeof pupils>();
  for (const p of pupils) { if (!byStream.has(p.stream_id)) byStream.set(p.stream_id, []); byStream.get(p.stream_id)!.push(p); }
  const mA: string[] = [], mP: string[] = [], mS: (number | null)[] = [], mE: (string | null)[] = [];
  for (const a of assess) {
    for (const p of byStream.get(a.ss.stream_id) ?? []) {
      const ability = 42 + rnd(`ab${p.id}`) * 44;
      const bias = (rnd(`sb${a.ss.subject_idx}`) - 0.5) * 14;
      const noise = (rnd(`n${p.id}${a.id}`) - 0.5) * 18 + (a.termIdx === 2 ? (rnd(`d${p.id}`) - 0.4) * 8 : 0);
      const pct = Math.max(8, Math.min(98, ability + bias + noise));
      const blank = rnd(`bl${p.id}${a.id}`) < (a.kind === 'exam' ? 0.015 : 0.06);
      mA.push(a.id); mP.push(p.id); mS.push(blank ? null : Math.round((a.max * pct) / 100)); mE.push(a.ss.teacher_id ?? owner);
    }
  }
  await c.query(
    `INSERT INTO marks(assessment_id, pupil_id, score, client_uuid, client_ts, entered_by)
     SELECT a, p, s, gen_random_uuid(), now(), e FROM unnest($1::uuid[], $2::uuid[], $3::numeric[], $4::uuid[]) AS t(a, p, s, e)`, [mA, mP, mS, mE]);

  // attendance: the last 15 school days of the running term (weekdays only), a few pupils often away
  const termStart = term2?.start_date ?? addDays(today, -30);
  const days: string[] = [];
  for (let d = today, guard = 0; days.length < 15 && d >= termStart && guard < 80; d = addDays(d, -1), guard++) {
    const dow = new Date(`${d}T00:00:00Z`).getUTCDay();
    if (dow !== 0 && dow !== 6) days.push(d);
  }
  const aP: string[] = [], aS: string[] = [], aD: string[] = [], aT: string[] = [], aM: (string | null)[] = [];
  const skipToday = streams.find((s) => s.campus_name === 'Blantyre' && s.class_name === 'Form 1' && s.name === 'A')?.id; // left open so the demo teacher can take it
  const streamCt = new Map(streams.map((s) => [s.id, classTeacher(s)]));
  for (const p of pupils) {
    const chronic = hash(`ch${p.id}`) % 9 === 0;
    for (const d of days) {
      if (d === today && p.stream_id === skipToday) continue;
      const x = rnd(`at${p.id}${d}`);
      const status = x < (chronic ? 0.27 : 0.025) ? 'absent' : x < (chronic ? 0.31 : 0.055) ? 'late' : x > 0.995 ? 'excused' : 'present';
      aP.push(p.id); aS.push(p.stream_id); aD.push(d); aT.push(status); aM.push(streamCt.get(p.stream_id) ?? head?.id ?? owner);
    }
  }
  await c.query(
    `INSERT INTO attendance(school_id, pupil_id, stream_id, date, status, client_uuid, client_ts, marked_by)
     SELECT $1, p, s, d, st, gen_random_uuid(), now(), m FROM unnest($2::uuid[], $3::uuid[], $4::date[], $5::text[], $6::uuid[]) AS t(p, s, d, st, m)`, [sid, aP, aS, aD, aT, aM]);

  // a few report card comments for Term 1
  if (term1) {
    for (const p of pupils) {
      const h = hash(`cm${p.id}`);
      if (h % 3 !== 0) continue;
      await c.query('INSERT INTO report_comments(school_id, pupil_id, term_id, class_teacher_comment, head_comment) VALUES ($1,$2,$3,$4,$5)',
        [sid, p.id, term1.id, CT_COMMENTS[h % CT_COMMENTS.length], h % 6 === 0 ? HEAD_COMMENTS[h % HEAD_COMMENTS.length] : null]);
    }
  }
  log(`Phase 2 demo data added: ${subj.length} subjects, ${ssRows.length} class subjects, ${mA.length} marks, ${aP.length} attendance rows.`);
  return creds;
}
