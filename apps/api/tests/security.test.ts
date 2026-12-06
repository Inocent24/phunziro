import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app';
import { app, login, PHONES, PW, pool } from './helpers';
import { as, assessment, mark, P2, randomUUID, ts, World2, world2 } from './p2helpers';
import { checkDemoConfig, config } from '../src/config';
import { setClock } from '../src/clock';
import { templateConfig } from '../src/defaults';

let w: World2;
beforeEach(async () => { w = await world2(); });
afterEach(() => { config.demoMode = false; });

const cookieOf = (res: any) => String(res.headers['set-cookie']).split(';')[0];

describe('H1: demo mode guard', () => {
  it('refuses to start in production with DEMO_MODE=true unless ALLOW_DEMO_IN_PRODUCTION=true', () => {
    expect(() => checkDemoConfig({ NODE_ENV: 'production', DEMO_MODE: 'true' })).toThrow(/not allowed in production/);
    expect(checkDemoConfig({ NODE_ENV: 'production', DEMO_MODE: 'true', ALLOW_DEMO_IN_PRODUCTION: 'true' })).toBe(true);
    expect(checkDemoConfig({ NODE_ENV: 'production', DEMO_MODE: 'false' })).toBe(false);
    expect(checkDemoConfig({ NODE_ENV: 'production' })).toBe(false);
    expect(checkDemoConfig({ NODE_ENV: 'development', DEMO_MODE: 'true' })).toBe(true);
  });
  it('demo accounts and logins only work for users AND schools flagged is_demo', async () => {
    config.demoMode = true;
    await pool.query('UPDATE users SET is_demo=true');
    // school not flagged: nothing is listed and nobody can log in, even a flagged user
    expect((await request(app).get('/api/demo/accounts')).body.accounts).toEqual([]);
    expect((await request(app).post('/api/demo/login').send({ userId: w.users.owner })).status).toBe(403);
    await pool.query('UPDATE schools SET is_demo=true');
    expect((await request(app).get('/api/demo/accounts')).body.accounts.length).toBeGreaterThan(0);
    expect((await request(app).post('/api/demo/login').send({ userId: w.users.owner })).status).toBe(200);
    // school flagged but user not
    await pool.query('UPDATE users SET is_demo=false WHERE id=$1', [w.users.owner]);
    expect((await request(app).post('/api/demo/login').send({ userId: w.users.owner })).status).toBe(403);
  });
});

describe('M1: teachers only read pupils of their own streams', () => {
  let other: string;
  beforeEach(async () => {
    other = (await pool.query(`INSERT INTO pupils(school_id, campus_id, admission_no, first_name, last_name, sex, stream_id, admitted_on, notes)
      VALUES ($1,$2,'1500','Dina','Other','female',$3,'2026-01-05','medical note') RETURNING id`, [w.sid, w.c1, w.streams.c1f2])).rows[0].id;
  });
  it('list, search, filter, profile and attendance hide pupils in other streams', async () => {
    const t = await as(PHONES.teacher1);
    const names = (await t.get('/api/pupils?limit=200')).body.pupils.map((p: any) => p.first_name).sort();
    expect(names).toEqual(['Alice', 'Bella', 'Cara']);
    expect((await t.get('/api/pupils?q=Dina')).body.pupils).toEqual([]);
    expect((await t.get(`/api/pupils?stream_id=${w.streams.c1f2}`)).body.pupils).toEqual([]);
    expect((await t.get(`/api/pupils/${other}`)).status).toBe(404);
    expect((await t.get(`/api/pupils/${other}/attendance`)).status).toBe(404);
    expect((await t.get(`/api/pupils/${w.pupils.a}`)).status).toBe(200);
    expect((await t.get(`/api/pupils/${w.pupils.a}/attendance`)).status).toBe(200);
  });
  it('a subject teacher sees the class; a teacher with no classes sees nobody; head and bursar are unchanged', async () => {
    expect((await (await as(P2.teacherB)).get('/api/pupils')).body.pupils).toHaveLength(3);
    expect((await (await as(P2.teacherZ)).get('/api/pupils')).body.pupils).toEqual([]);
    expect((await (await as(PHONES.head1)).get('/api/pupils')).body.pupils).toHaveLength(4);
    expect((await (await as(PHONES.bursar1)).get('/api/pupils')).body.pupils).toHaveLength(4);
    expect((await (await as(PHONES.head1)).get(`/api/pupils/${other}`)).status).toBe(200);
  });
});

describe('M2: the server refuses sync rows queued by another user', () => {
  it('rows that claim a different user or school are rejected, not saved', async () => {
    const t = await as(PHONES.teacher1);
    const base = { pupil_id: w.pupils.a, date: '2026-11-26', status: 'present', client_ts: ts() };
    const rows = [
      { ...base, client_uuid: randomUUID(), user_id: w.users.teacher1 },
      { ...base, client_uuid: randomUUID(), user_id: w.users.head1 },
      { ...base, client_uuid: randomUUID(), school_id: randomUUID() },
    ];
    const r = (await t.post('/api/attendance/sync').send({ rows })).body;
    expect(r.saved).toBe(1);
    expect(r.rejected).toHaveLength(2);
    const aid = await assessment(w, w.sEng, 'T', 20, 20);
    const m = (await t.post('/api/marks/sync').send({ rows: [{ client_uuid: randomUUID(), assessment_id: aid, pupil_id: w.pupils.a, score: 5, client_ts: ts(), user_id: w.users.head1 }] })).body;
    expect(m.rejected).toHaveLength(1);
    expect((await pool.query('SELECT COUNT(*)::int AS n FROM marks')).rows[0].n).toBe(0);
  });
});

describe('M3: the audit log keeps every change of a large save', () => {
  const N = 350;
  async function manyPupils() {
    await pool.query(
      `INSERT INTO pupils(school_id, campus_id, admission_no, first_name, last_name, sex, stream_id, admitted_on)
       SELECT $1, $2, 'B' || g, 'Bulk' || g, 'Pupil', 'male', $3, '2026-01-05' FROM generate_series(1, ${N}) g`, [w.sid, w.c1, w.streams.c1f1]);
    return (await pool.query(`SELECT id FROM pupils WHERE admission_no LIKE 'B%' ORDER BY admission_no`)).rows.map((r) => r.id as string);
  }
  it('attendance: all changes are in the audit row', async () => {
    const ids = await manyPupils();
    const t = await as(PHONES.teacher1);
    const res = await t.post('/api/attendance/sync').send({ rows: ids.map((id) => ({ client_uuid: randomUUID(), pupil_id: id, date: '2026-11-26', status: 'absent', client_ts: ts() })) });
    expect(res.body.saved).toBe(N);
    const a = (await pool.query(`SELECT after FROM audit_log WHERE action='attendance.save'`)).rows;
    expect(a).toHaveLength(1);
    expect(a[0].after.changed).toBe(N);
    expect(a[0].after.changes).toHaveLength(N);
  });
  it('marks: all changes are in the audit row', async () => {
    const ids = await manyPupils();
    const aid = await assessment(w, w.sEng, 'Big test', 100, 100);
    const t = await as(PHONES.teacher1);
    const res = await t.post('/api/marks/sync').send({ rows: ids.map((id, i) => ({ client_uuid: randomUUID(), assessment_id: aid, pupil_id: id, score: i % 100, client_ts: ts() })) });
    expect(res.body.saved).toBe(N);
    const a = (await pool.query(`SELECT after FROM audit_log WHERE action='marks.save'`)).rows;
    expect(a).toHaveLength(1);
    expect(a[0].after.changes).toHaveLength(N);
  });
});

describe('L2: the report-card hold also covers /results', () => {
  it('a teacher gets no marks for a pupil with unpaid fees; head and owner still do', async () => {
    const e = await assessment(w, w.sEng, 'Exam', 100, 100);
    for (const p of [w.pupils.a, w.pupils.b]) await mark(e, p, 70);
    await w.item(w.t2, w.f1, 'Tuition', 50000);
    for (const p of [w.pupils.a, w.pupils.b, w.pupils.c]) await pool.query(`INSERT INTO bills(school_id, pupil_id, term_id, total) VALUES ($1,$2,$3,50000)`, [w.sid, p, w.t2]);
    for (const p of [w.pupils.a, w.pupils.b, w.pupils.c]) await pool.query(`INSERT INTO bill_lines(bill_id, kind, description, amount) SELECT id, 'item', 'Tuition', 50000 FROM bills WHERE pupil_id=$1`, [p]);
    await pool.query(`INSERT INTO payments(school_id, campus_id, pupil_id, term_id, amount, method, paid_on, receipt_no, recorded_by) VALUES ($1,$2,$3,$4,50000,'cash','2026-11-26','TS-9',$5)`, [w.sid, w.c1, w.pupils.b, w.t2, w.users.bursar1]);
    const url = `/api/results?stream_id=${w.streams.c1f1}`;
    const find = (r: any, id: string) => r.body.pupils.find((p: any) => p.id === id);
    // hold off: everything visible
    expect(find(await (await as(PHONES.teacher1)).get(url), w.pupils.a).average).toBe(70);
    await pool.query('UPDATE schools SET hold_reports_until_fees_cleared=true');
    const t = await (await as(PHONES.teacher1)).get(url);
    expect(find(t, w.pupils.a)).toMatchObject({ held: true, average: null, position: null, subjects: {} });
    expect(JSON.stringify(find(t, w.pupils.a))).not.toContain('50000');
    expect(find(t, w.pupils.b)).toMatchObject({ held: false, average: 70 });
    expect(find(await (await as(PHONES.head1)).get(url), w.pupils.a)).toMatchObject({ held: false, average: 70 });
    expect(find(await (await as(PHONES.owner)).get(url), w.pupils.a).average).toBe(70);
  });
});

describe('L4: marks and registers of an ended term are read-only for teachers', () => {
  it('a teacher cannot change marks or tests of an ended term; head and owner can, with an audit row', async () => {
    const old = await assessment(w, w.sEng, 'T1 test', 20, 20, w.t1);
    const put = (a: any, score: number) => a.post(`/api/assessments/${old}/marks`).send({ rows: [{ client_uuid: randomUUID(), pupil_id: w.pupils.a, score, client_ts: ts() }] });
    const t = await as(PHONES.teacher1);
    const r = await put(t, 10);
    expect(r.status).toBe(403);
    expect(r.body.error).toMatch(/ended/);
    expect((await t.patch(`/api/assessments/${old}`).send({ name: 'New name' })).status).toBe(403);
    expect((await t.post(`/api/stream-subjects/${w.sEng}/assessments`).send({ name: 'Late', kind: 'test', max_mark: 10, weight: 10, term_id: w.t1 })).status).toBe(403);
    expect((await t.get(`/api/stream-subjects/${w.sEng}/grid?term_id=${w.t1}`)).body.can_edit).toBe(false);
    expect((await t.get(`/api/stream-subjects/${w.sEng}/grid`)).body.can_edit).toBe(true);
    expect((await put(await as(PHONES.head1), 12)).status).toBe(200);
    expect((await put(await as(PHONES.owner), 13)).status).toBe(200);
    expect((await pool.query(`SELECT COUNT(*)::int AS n FROM audit_log WHERE action='marks.save'`)).rows[0].n).toBe(2);
    expect((await as(PHONES.head1).then((h) => h.patch(`/api/assessments/${old}`).send({ name: 'Renamed' }))).status).toBe(200);
  });
  it('a teacher cannot save a register dated inside an ended term; the head can', async () => {
    setClock(new Date('2026-05-01T08:00:00Z')); // term 1 ended on 2026-04-30
    const row = { client_uuid: randomUUID(), pupil_id: w.pupils.a, date: '2026-04-30', status: 'present', client_ts: new Date('2026-05-01T07:00:00Z').toISOString() };
    const t = await as(PHONES.teacher1);
    const r = (await t.post('/api/attendance/sync').send({ rows: [row] })).body;
    expect(r.saved).toBe(0);
    expect(r.rejected[0].error).toMatch(/ended/);
    const reg = (await t.get(`/api/attendance/register?stream_id=${w.streams.c1f1}&date=2026-04-30`)).body;
    expect(reg.can_edit).toBe(false);
    const h = await as(PHONES.head1);
    expect((await h.post('/api/attendance/sync').send({ rows: [{ ...row, client_uuid: randomUUID() }] })).body.saved).toBe(1);
  });
});

describe('L5: a results sheet only uses marks entered for its own stream', () => {
  it('a pupil who moved mid-term does not mix the old stream\'s marks into the new sheet', async () => {
    // Alice has English 80 in Form 1 A (this stream) and English 20 from a test in another stream
    const e1 = await assessment(w, w.sEng, 'Exam', 100, 100);
    await mark(e1, w.pupils.a, 80);
    const ss2 = (await pool.query('INSERT INTO stream_subjects(school_id, stream_id, subject_id, teacher_id) VALUES ($1,$2,$3,$4) RETURNING id', [w.sid, w.streams.c1f2, w.english, w.teacherB])).rows[0].id;
    const e2 = await assessment(w, ss2, 'Exam', 100, 100);
    await mark(e2, w.pupils.a, 20);
    const sheet = (await (await as(PHONES.head1)).get(`/api/results?stream_id=${w.streams.c1f1}`)).body;
    const alice = sheet.pupils.find((p: any) => p.id === w.pupils.a);
    expect(alice.subjects[w.english].percent).toBe(80);
    expect(alice.average).toBe(80);
  });
});

describe('L8: a pupil move is dated in school time', () => {
  it('00:30 in Blantyre on the 27th is recorded as the 27th, not the 26th', async () => {
    setClock(new Date('2026-11-26T22:30:00Z'));
    const o = await as(PHONES.owner);
    expect((await o.post(`/api/pupils/${w.pupils.a}/move`).send({ stream_id: w.streams.c1f2 })).status).toBe(200);
    const h = (await pool.query('SELECT started_on::text AS s, ended_on::text AS e, stream_id FROM pupil_stream_history WHERE pupil_id=$1 ORDER BY id', [w.pupils.a])).rows;
    expect(h[0].e).toBe('2026-11-27');
    expect(h[1]).toMatchObject({ s: '2026-11-27', stream_id: w.streams.c1f2 });
  });
});

describe('L9: query strings are validated', () => {
  it('a malformed id in a query string is a clear 400', async () => {
    const o = await as(PHONES.owner);
    for (const url of ['/api/streams?campus_id=nope', '/api/teachers?campus_id=nope', `/api/pupils/${w.pupils.a}/optional-items?term_id=nope`,
      '/api/reports/collections?campus_id=nope', `/api/stream-subjects/${w.sEng}/grid?term_id=nope`, `/api/pupils/${w.pupils.a}/attendance?term_id=nope`]) {
      expect((await o.get(url)).status, url).toBe(400);
    }
    expect((await o.get('/api/streams?campus_id=')).status).toBe(200);
  });
});

describe('L10: sign-out ends the session on the server', () => {
  it('the old cookie stops working after sign-out', async () => {
    const { agent, res } = await login(PHONES.bursar1);
    const old = cookieOf(res);
    expect((await request(app).get('/api/auth/me').set('Cookie', old)).status).toBe(200);
    expect((await agent.post('/api/auth/logout').send({})).status).toBe(200);
    expect((await request(app).get('/api/auth/me').set('Cookie', old)).status).toBe(401);
    expect((await login(PHONES.bursar1)).res.status).toBe(200); // a fresh sign-in works
  });
  it('password reset and deactivation also end old sessions; logout with no cookie is harmless', async () => {
    const { res } = await login(PHONES.teacher1);
    const old = cookieOf(res);
    const o = await as(PHONES.owner);
    await o.post(`/api/staff/${w.users.teacher1}/password`).send({ new_password: 'another-pass-1' });
    expect((await request(app).get('/api/auth/me').set('Cookie', old)).status).toBe(401);
    expect((await request(app).post('/api/auth/logout').send({})).status).toBe(200);
  });
});

describe('L10b: signing out of a shared demo account', () => {
  it('only clears the cookie: another browser on the same demo account stays signed in', async () => {
    await pool.query('UPDATE users SET is_demo=true WHERE id=$1', [w.users.bursar1]);
    const a = await login(PHONES.bursar1);
    const b = await login(PHONES.bursar1);
    expect((await a.agent.post('/api/auth/logout').send({})).status).toBe(200);
    expect((await request(app).get('/api/auth/me').set('Cookie', cookieOf(b.res))).status).toBe(200);
    expect((await request(app).get('/api/auth/me').set('Cookie', cookieOf(a.res))).status).toBe(200);
  });
  it('a real (non-demo) user still ends every session on sign-out', async () => {
    const a = await login(PHONES.bursar1);
    const b = await login(PHONES.bursar1);
    await a.agent.post('/api/auth/logout').send({});
    expect((await request(app).get('/api/auth/me').set('Cookie', cookieOf(b.res))).status).toBe(401);
  });
});

describe('L11: logins are audited and the limiter is per phone and IP', () => {
  const log = async (action: string) => (await pool.query('SELECT user_id, after FROM audit_log WHERE action=$1', [action])).rows;
  it('audits success, failure and lockout', async () => {
    await login(PHONES.bursar1);
    expect(await log('auth.login')).toHaveLength(1);
    for (let i = 0; i < config.maxFailedLogins; i++) await login(PHONES.bursar1, 'wrong-password');
    expect(await log('auth.login_failed')).toHaveLength(config.maxFailedLogins);
    const locked = await log('auth.locked');
    expect(locked).toHaveLength(1);
    expect(locked[0].user_id).toBe(w.users.bursar1);
    expect((await log('auth.login_failed'))[0].after).toHaveProperty('ip');
    // while locked even the right password fails, and is recorded
    expect((await login(PHONES.bursar1)).res.status).toBe(401);
    expect((await log('auth.login_failed'))).toHaveLength(config.maxFailedLogins + 1);
  });
  it('one person guessing one phone number does not block other people on the same IP', async () => {
    const limited = createApp({ rateLimit: true });
    const attempt = (phone: string, password: string) => request(limited).post('/api/auth/login').send({ phone, password });
    let last = 0;
    for (let i = 0; i < 21; i++) last = (await attempt('0999000099', 'wrong-pass-xx')).status; // unknown phone: no lockout, only the limiter
    expect(last).toBe(429);
    expect((await attempt('0999000099', 'wrong-pass-xx')).status).toBe(429);
    expect((await attempt(PHONES.head1, PW)).status).toBe(200); // same IP, different phone
  });
});

describe('L12: payments of a pupil who changed campus follow the pupil', () => {
  it('the new campus can see, open and void old payments; the owner always can', async () => {
    const b1 = await as(PHONES.bursar1);
    const pay = await b1.post(`/api/pupils/${w.pupils.a}/payments`).send({ amount: 5000, method: 'cash' });
    expect(pay.status).toBe(201);
    const id = pay.body.payment.id;
    expect((await (await as(PHONES.owner)).post(`/api/pupils/${w.pupils.a}/move`).send({ stream_id: w.streams.c2f1 })).status).toBe(200);
    const b2 = await as(PHONES.bursar2);
    expect((await b2.get(`/api/payments/${id}`)).status).toBe(200);
    expect((await b2.get('/api/payments')).body.payments.map((p: any) => p.id)).toContain(id);
    const v = await b2.post(`/api/payments/${id}/void`).send({ reason: 'Entered by mistake' });
    expect(v.status).toBe(200);
    expect((await pool.query(`SELECT COUNT(*)::int AS n FROM audit_log WHERE action='payment.void'`)).rows[0].n).toBe(1);
    // an unrelated campus still cannot touch it, and the owner can open it
    const p2 = (await b1.post(`/api/pupils/${w.pupils.b}/payments`).send({ amount: 100, method: 'cash' })).body.payment.id;
    expect((await b2.get(`/api/payments/${p2}`)).status).toBe(404);
    expect((await b2.post(`/api/payments/${p2}/void`).send({ reason: 'Not mine to void' })).status).toBe(404);
    expect((await (await as(PHONES.owner)).get(`/api/payments/${id}`)).status).toBe(200);
  });
});

describe('L6: report-card logo', () => {
  const cfg = (logo_url: string) => ({
    header: { school_name: '', motto: '', address: '', logo_url, title: 'Report card' },
    columns: { marks: true, grade: true, points: false, subject_position: false, teacher: false, remark: true },
    overall: { average: true, points: false, position: true, attendance: true, change: false },
    comments: { class_teacher: true, head: true }, signatures: [], show_next_term: true, show_fee_balance: false, footer: '',
  });
  it('allows a same-origin path or a data: image only', () => {
    for (const ok of ['', '/logo.png', '/img/school-logo.svg', 'data:image/png;base64,iVBORw0KGgo=']) expect(templateConfig.safeParse(cfg(ok)).success, ok).toBe(true);
    for (const bad of ['https://evil.example/x.png', 'http://x/y.png', '//evil.example/x.png', '/\\evil.example', 'javascript:alert(1)', 'data:text/html;base64,AAAA', '/../etc/passwd', 'logo.png']) {
      expect(templateConfig.safeParse(cfg(bad)).success, bad).toBe(false);
    }
  });
  it('the template routes reject an external logo', async () => {
    const o = await as(PHONES.owner);
    expect((await o.post('/api/report-templates').send({ name: 'Mine', config: cfg('https://evil.example/x.png') })).status).toBe(400);
    expect((await o.post('/api/report-templates').send({ name: 'Mine', config: cfg('/logo.png') })).status).toBe(201);
  });
});

describe('body size limits: the 2.5 MB import parser runs only after login', () => {
  it('an unauthenticated import request with a ~1 MB body gets 401 and is never parsed', async () => {
    const send = (n: number) => request(app).post('/api/import/parse').set('Content-Type', 'application/json').send(JSON.stringify({ csv: 'x'.repeat(n) }));
    expect((await send(300_000)).status).toBe(401); // not 413 (the 100 kb parser skips /api/import) and not 400/200 (nothing was parsed)
    // the server answers 401 without reading the body, so a client still writing 1 MB may see the socket close first
    const big: any = await send(1_000_000).then((r) => r, (e) => e);
    if (big.status !== undefined) expect(big.status).toBe(401);
    else expect(['EPIPE', 'ECONNRESET']).toContain(big.code);
  });
  it('a logged-in finance user can post an import body over 100 kb, while other routes still refuse it', async () => {
    const o = await as(PHONES.owner);
    const csv = 'Date,Amount,Ref,Txn\n' + '2026-11-01,1000,reference-number-0000000000000000,txn-0000000000000000\n'.repeat(3000); // ~200 kb
    const ok = await o.post('/api/import/parse').send({ csv });
    expect(ok.status).not.toBe(413);
    expect(ok.status).toBe(200);
    const tooBig = await o.post('/api/pupils').send({ notes: 'x'.repeat(200_000) });
    expect(tooBig.status).toBe(413);
    expect(tooBig.body.error).toBe('Request too large');
    const bad = await o.post('/api/import/parse').set('Content-Type', 'application/json').send('{not json');
    expect(bad.status).toBe(400);
    expect(bad.body.error).toBe('Invalid JSON');
  });
});
