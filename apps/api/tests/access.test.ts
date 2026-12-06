import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { app, as, login, PHONES, PW, pool, world, World } from './helpers';

let w: World;
beforeEach(async () => { w = await world(); });

describe('login and roles', () => {
  it('logs in with a phone number, sets an httpOnly cookie, and protects routes', async () => {
    expect((await request(app).get('/api/pupils')).status).toBe(401);
    const { res } = await login(PHONES.owner);
    expect(res.status).toBe(200);
    expect(res.body.user.role).toBe('owner');
    const cookie = String(res.headers['set-cookie']);
    expect(cookie).toMatch(/cs_token=/);
    expect(cookie).toMatch(/HttpOnly/i);
    expect((await login('+265 999 000 001')).res.status).toBe(200); // phone is normalised
  });
  it('rejects a wrong password and a deactivated account', async () => {
    expect((await login(PHONES.owner, 'wrong-password')).res.status).toBe(401);
    expect((await login('0999999999')).res.status).toBe(401);
    await pool.query('UPDATE users SET is_active=false WHERE id=$1', [w.users.teacher1]);
    expect((await login(PHONES.teacher1)).res.status).toBe(401);
  });
  it('a deactivated account loses its session at once', async () => {
    const t = await as(PHONES.teacher1);
    expect((await t.get('/api/pupils')).status).toBe(200);
    await pool.query('UPDATE users SET is_active=false WHERE id=$1', [w.users.teacher1]);
    expect((await t.get('/api/pupils')).status).toBe(401);
  });
  it('staff accounts are owner only', async () => {
    const owner = await as(PHONES.owner);
    expect((await owner.get('/api/staff')).body.staff).toHaveLength(5);
    for (const p of [PHONES.head1, PHONES.bursar1, PHONES.teacher1]) {
      const a = await as(p);
      expect((await a.get('/api/staff')).status).toBe(403);
      expect((await a.post('/api/staff').send({ full_name: 'X Y', phone: '0881112233', role: 'teacher', campus_id: w.c1, password: 'abcdefgh1' })).status).toBe(403);
    }
  });
  it('owner can add, edit, deactivate and reset the password of staff', async () => {
    const owner = await as(PHONES.owner);
    const add = await owner.post('/api/staff').send({ full_name: 'New Bursar', phone: '0881112233', role: 'bursar', campus_id: w.c2, password: 'first-pass-1' });
    expect(add.status).toBe(201);
    const id = add.body.staff.id;
    expect((await login('0881112233', 'first-pass-1')).res.status).toBe(200);
    expect((await owner.post('/api/staff').send({ full_name: 'Dup', phone: '0881112233', role: 'teacher', campus_id: w.c1, password: 'first-pass-1' })).status).toBe(409);
    expect((await owner.post('/api/staff').send({ full_name: 'No Campus', phone: '0881112244', role: 'teacher', password: 'first-pass-1' })).status).toBe(400);
    expect((await owner.patch(`/api/staff/${id}`).send({ full_name: 'Renamed Bursar' })).body.staff.full_name).toBe('Renamed Bursar');
    expect((await owner.post(`/api/staff/${id}/password`).send({ new_password: 'second-pass-2' })).status).toBe(200);
    expect((await login('0881112233', 'first-pass-1')).res.status).toBe(401);
    expect((await login('0881112233', 'second-pass-2')).res.status).toBe(200);
    expect((await owner.patch(`/api/staff/${id}`).send({ is_active: false })).status).toBe(200);
    expect((await login('0881112233', 'second-pass-2')).res.status).toBe(401);
    expect((await owner.patch(`/api/staff/${w.users.owner}`).send({ is_active: false })).status).toBe(400); // not yourself
  });
  it('only the owner changes school settings; the bursar cannot add pupils', async () => {
    expect((await (await as(PHONES.head1)).patch('/api/school').send({ name: 'Hacked' })).status).toBe(403);
    expect((await (await as(PHONES.owner)).patch('/api/school').send({ name: 'Renamed School' })).body.school.name).toBe('Renamed School');
    const b = await as(PHONES.bursar1);
    const r = await b.post('/api/pupils').send({ first_name: 'A', last_name: 'B', sex: 'male', stream_id: w.streams.c1f1, guardians: [{ name: 'Parent X', phone: '0991234567' }] });
    expect(r.status).toBe(403);
  });
});

describe('campus scoping', () => {
  it('opening a pupil from another campus is still a 404, but says which campus and carries a code', async () => {
    const b1 = await as(PHONES.bursar1);
    const r = await b1.get(`/api/pupils/${w.pupils.z}`);
    expect(r.status).toBe(404);
    expect(r.body.code).toBe('other_campus');
    expect(r.body.error).toMatch(/campus\. Ask the owner/);
    expect((await b1.get('/api/pupils/00000000-0000-4000-8000-000000000000')).body.error).toBe('Pupil not found');
  });
  it('a campus-1 bursar cannot list, read or pay for a campus-2 pupil', async () => {
    const b1 = await as(PHONES.bursar1);
    const list = (await b1.get('/api/pupils?status=all')).body.pupils.map((p: any) => p.id);
    expect(list).toContain(w.pupils.a);
    expect(list).not.toContain(w.pupils.z);
    expect((await b1.get(`/api/pupils/${w.pupils.z}`)).status).toBe(404);
    expect((await b1.get(`/api/pupils/${w.pupils.z}/statement`)).status).toBe(404);
    const pay = await b1.post(`/api/pupils/${w.pupils.z}/payments`).send({ amount: 1000, method: 'cash' });
    expect([403, 404]).toContain(pay.status);
    expect((await pool.query('SELECT COUNT(*)::int AS n FROM payments')).rows[0].n).toBe(0);
    expect((await b1.get(`/api/pupils?campus_id=${w.c2}`)).status).toBe(403);
  });
  it('the owner sees every campus and can narrow to one', async () => {
    const o = await as(PHONES.owner);
    expect((await o.get('/api/pupils')).body.total).toBe(3);
    expect((await o.get(`/api/pupils?campus_id=${w.c2}`)).body.total).toBe(1);
  });
  it('a campus-2 bursar sees only campus 2, and cannot void a campus-1 payment', async () => {
    const b1 = await as(PHONES.bursar1);
    const p = await b1.post(`/api/pupils/${w.pupils.a}/payments`).send({ amount: 5000, method: 'cash' });
    expect(p.status).toBe(201);
    const b2 = await as(PHONES.bursar2);
    expect((await b2.get('/api/pupils')).body.pupils.map((x: any) => x.id)).toEqual([w.pupils.z]);
    expect((await b2.post(`/api/payments/${p.body.payment.id}/void`).send({ reason: 'not mine' })).status).toBe(404);
    expect((await b2.get(`/api/payments/${p.body.payment.id}`)).status).toBe(404);
  });
  it('a teacher reads class lists of their own classes but never sees fees', async () => {
    await pool.query('UPDATE streams SET class_teacher_id=$2 WHERE id=$1', [w.streams.c1f1, w.users.teacher1]);
    const t = await as(PHONES.teacher1);
    const list = (await t.get('/api/pupils')).body.pupils;
    expect(list).toHaveLength(2);
    expect(list[0]).not.toHaveProperty('balance');
    expect((await t.get(`/api/pupils/${w.pupils.a}/statement`)).status).toBe(403);
    expect((await t.get('/api/fee-items')).status).toBe(403);
    expect((await t.get('/api/home')).body.fees).toBeNull();
  });
});

describe('module switches', () => {
  it('switching fees off blocks fee routes with 403 and hides balances; switching on restores them', async () => {
    const owner = await as(PHONES.owner);
    const b1 = await as(PHONES.bursar1);
    expect((await b1.get('/api/fee-items')).status).toBe(200);
    expect((await owner.put('/api/modules/fees').send({ enabled: false })).status).toBe(200);
    expect((await b1.get('/api/fee-items')).status).toBe(403);
    expect((await b1.get(`/api/pupils/${w.pupils.a}/statement`)).status).toBe(403);
    expect((await b1.post(`/api/pupils/${w.pupils.a}/payments`).send({ amount: 1000, method: 'cash' })).status).toBe(403);
    expect((await owner.post('/api/bills/generate').send({})).status).toBe(403);
    expect((await owner.get('/api/reports/defaulters')).status).toBe(403);
    expect((await b1.get('/api/pupils')).body.pupils[0]).not.toHaveProperty('balance');
    expect((await b1.get('/api/auth/me')).body.modules.fees).toBe(false);
    expect((await b1.put('/api/modules/fees').send({ enabled: true })).status).toBe(403); // not the owner
    await owner.put('/api/modules/fees').send({ enabled: true });
    expect((await b1.get('/api/fee-items')).status).toBe(200);
  });
});

describe('pupils', () => {
  it('adds a pupil with guardians, keeps admission numbers unique, moves stream, marks as left and never deletes', async () => {
    const h = await as(PHONES.head1);
    const body = { first_name: 'Neo', last_name: 'Banda', sex: 'male', stream_id: w.streams.c1f1, guardians: [{ name: 'Mrs Banda', phone: '0881 234 567', relationship: 'Mother' }] };
    const r = await h.post('/api/pupils').send({ ...body, admission_no: '5555' });
    expect(r.status).toBe(201);
    expect(r.body.guardians[0].phone).toBe('0881234567');
    expect((await h.post('/api/pupils').send({ ...body, admission_no: '5555' })).status).toBe(409);
    expect((await h.post('/api/pupils').send({ ...body, guardians: [{ name: 'Bad Phone', phone: '12345' }] })).status).toBe(400);
    const auto = await h.post('/api/pupils').send(body);
    expect(auto.body.pupil.admission_no).toBe('5556');
    const id = r.body.pupil.id;
    expect((await h.post(`/api/pupils/${id}/move`).send({ stream_id: w.streams.c1f2 })).body.pupil.class_name).toBe('Form 2');
    expect((await h.post(`/api/pupils/${id}/move`).send({ stream_id: w.streams.c2f1 })).status).toBe(403); // other campus
    const left = await h.post(`/api/pupils/${id}/status`).send({ status: 'transferred' });
    expect(left.body.pupil.status).toBe('transferred');
    expect((await h.get('/api/pupils')).body.pupils.map((p: any) => p.id)).not.toContain(id);
    expect((await h.get('/api/pupils?status=transferred')).body.pupils.map((p: any) => p.id)).toContain(id);
    expect((await h.get('/api/pupils?q=nEo')).body.total).toBeGreaterThan(0);
    expect((await h.get('/api/pupils?q=5555&status=all')).body.pupils[0].id).toBe(id);
    expect((await h.delete(`/api/pupils/${id}`).send({})).status).toBe(404); // no delete route exists
  });
});
