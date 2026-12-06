import bcrypt from 'bcryptjs';
import request from 'supertest';
import { createApp } from '../src/app';
import { pool } from '../src/db';
import { setClock } from '../src/clock';

export const app = createApp();
export { pool };

// 10:00 school time on a fixed day: nothing depends on the real time of day.
export const FIXED_NOW = new Date('2026-11-26T08:00:00Z');
export const TODAY = '2026-11-26';

export const PW = 'test-pass-123';
export const PHONES = { owner: '0999000001', head1: '0999000002', bursar1: '0999000003', teacher1: '0999000004', bursar2: '0999000005' };

export type World = Awaited<ReturnType<typeof world>>;

export async function reset() {
  setClock(FIXED_NOW);
  await pool.query(`TRUNCATE audit_log, payments, bill_lines, bills, pupil_discounts, pupil_fee_items, fee_items, pupil_guardians, guardians, pupils,
    streams, classes, terms, academic_years, users, campuses, school_modules, schools RESTART IDENTITY CASCADE`);
}

/** A small school: 2 campuses, Form 1 and Form 2 with stream A on each campus, Term 1 (past) and Term 2 (current). */
export async function world() {
  await reset();
  const q = async (sql: string, p: any[] = []) => (await pool.query(sql, p)).rows[0];
  const school = await q(`INSERT INTO schools(name, level, receipt_prefix) VALUES ('Test School','secondary','TS') RETURNING id`);
  const sid = school.id;
  for (const m of ['fees', 'attendance', 'marks', 'messages']) await pool.query('INSERT INTO school_modules VALUES ($1,$2,true)', [sid, m]);
  const c1 = (await q(`INSERT INTO campuses(school_id, name) VALUES ($1,'Blantyre') RETURNING id`, [sid])).id;
  const c2 = (await q(`INSERT INTO campuses(school_id, name) VALUES ($1,'Zomba') RETURNING id`, [sid])).id;
  const hash = bcrypt.hashSync(PW, 4);
  const mk = async (phone: string, role: string, campus: string | null) =>
    (await q('INSERT INTO users(school_id, campus_id, full_name, phone, password_hash, role) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id', [sid, campus, `User ${role}`, phone, hash, role])).id;
  const users = {
    owner: await mk(PHONES.owner, 'owner', null), head1: await mk(PHONES.head1, 'head', c1),
    bursar1: await mk(PHONES.bursar1, 'bursar', c1), teacher1: await mk(PHONES.teacher1, 'teacher', c1), bursar2: await mk(PHONES.bursar2, 'bursar', c2),
  };
  const y = (await q(`INSERT INTO academic_years(school_id, name, start_date, end_date) VALUES ($1,'2026','2026-01-01','2026-12-31') RETURNING id`, [sid])).id;
  const t1 = (await q(`INSERT INTO terms(school_id, academic_year_id, number, start_date, end_date, is_current) VALUES ($1,$2,1,'2026-01-05','2026-04-30',false) RETURNING id`, [sid, y])).id;
  const t2 = (await q(`INSERT INTO terms(school_id, academic_year_id, number, start_date, end_date, is_current) VALUES ($1,$2,2,'2026-09-01','2026-12-15',true) RETURNING id`, [sid, y])).id;
  const f1 = (await q(`INSERT INTO classes(school_id, name, sort_order) VALUES ($1,'Form 1',1) RETURNING id`, [sid])).id;
  const f2 = (await q(`INSERT INTO classes(school_id, name, sort_order) VALUES ($1,'Form 2',2) RETURNING id`, [sid])).id;
  const stream = async (campus: string, cls: string) => (await q(`INSERT INTO streams(school_id, campus_id, class_id, name) VALUES ($1,$2,$3,'A') RETURNING id`, [sid, campus, cls])).id;
  const streams = { c1f1: await stream(c1, f1), c1f2: await stream(c1, f2), c2f1: await stream(c2, f1) };
  const pupil = async (adm: string, first: string, campus: string, st: string) => {
    const id = (await q(`INSERT INTO pupils(school_id, campus_id, admission_no, first_name, last_name, sex, stream_id, admitted_on)
      VALUES ($1,$2,$3,$4,'Tester','female',$5,'2026-01-05') RETURNING id`, [sid, campus, adm, first, st])).id;
    const g = (await q(`INSERT INTO guardians(school_id, name, phone) VALUES ($1,'Parent','0991234567') RETURNING id`, [sid])).id;
    await pool.query('INSERT INTO pupil_guardians VALUES ($1,$2,true)', [id, g]);
    return id as string;
  };
  const pupils = { a: await pupil('1001', 'Alice', c1, streams.c1f1), b: await pupil('1002', 'Bella', c1, streams.c1f1), z: await pupil('2001', 'Zuri', c2, streams.c2f1) };
  const item = async (term: string, cls: string, name: string, amount: number, optional = false, campus: string | null = null) =>
    (await q('INSERT INTO fee_items(school_id, term_id, class_id, name, amount, optional, campus_id) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id', [sid, term, cls, name, amount, optional, campus])).id as string;
  return { sid, c1, c2, users, t1, t2, f1, f2, streams, pupils, item };
}

export async function login(phone: string, password = PW) {
  const agent = request.agent(app);
  const res = await agent.post('/api/auth/login').send({ phone, password });
  return { agent, res };
}
export const as = async (phone: string) => (await login(phone)).agent;
export const balanceOf = async (pupilId: string) =>
  Number((await pool.query('SELECT charges - paid AS b FROM pupil_balances WHERE pupil_id=$1', [pupilId])).rows[0].b);
