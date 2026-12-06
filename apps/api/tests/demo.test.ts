import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { app, PHONES, pool, world, World } from './helpers';
import { config } from '../src/config';

let w: World;
beforeEach(async () => { w = await world(); await pool.query('UPDATE schools SET is_demo=true'); });
afterEach(() => { config.demoMode = false; });

describe('one-tap demo login', () => {
  it('both endpoints are 404 when DEMO_MODE is off', async () => {
    await pool.query('UPDATE users SET is_demo=true');
    config.demoMode = false;
    expect((await request(app).get('/api/demo/accounts')).status).toBe(404);
    expect((await request(app).post('/api/demo/login').send({ userId: w.users.owner })).status).toBe(404);
  });
  it('lists only active demo accounts, with no phone, password or hash', async () => {
    config.demoMode = true;
    await pool.query('UPDATE users SET is_demo=true WHERE id = ANY($1::uuid[])', [[w.users.owner, w.users.bursar1, w.users.teacher1]]);
    await pool.query('UPDATE users SET is_active=false WHERE id=$1', [w.users.teacher1]);
    const r = await request(app).get('/api/demo/accounts');
    expect(r.status).toBe(200);
    expect(r.body.accounts.map((a: any) => a.id).sort()).toEqual([w.users.owner, w.users.bursar1].sort());
    expect(Object.keys(r.body.accounts[0]).sort()).toEqual(['campus_name', 'id', 'name', 'role']);
    const text = JSON.stringify(r.body);
    expect(text).not.toMatch(/phone|password|hash|0999/i);
    expect(text).not.toContain(PHONES.owner);
  });
  it('refuses a non-demo (or inactive) user with 403', async () => {
    config.demoMode = true;
    await pool.query('UPDATE users SET is_demo=true WHERE id=$1', [w.users.owner]);
    expect((await request(app).post('/api/demo/login').send({ userId: w.users.head1 })).status).toBe(403);
    await pool.query('UPDATE users SET is_active=false WHERE id=$1', [w.users.owner]);
    expect((await request(app).post('/api/demo/login').send({ userId: w.users.owner })).status).toBe(403);
    expect((await request(app).post('/api/demo/login').send({ userId: '00000000-0000-4000-8000-000000000000' })).status).toBe(403);
  });
  it('a demo login sets the normal session cookie, works on /auth/me, and is audited', async () => {
    config.demoMode = true;
    await pool.query('UPDATE users SET is_demo=true WHERE id=$1', [w.users.bursar1]);
    const agent = request.agent(app);
    const res = await agent.post('/api/demo/login').send({ userId: w.users.bursar1 });
    expect(res.status).toBe(200);
    expect(String(res.headers['set-cookie'])).toMatch(/cs_token=.*HttpOnly/i);
    expect(JSON.stringify(res.body)).not.toMatch(/password|hash/i);
    const me = await agent.get('/api/auth/me');
    expect(me.status).toBe(200);
    expect(me.body.user.role).toBe('bursar');
    expect((await agent.get('/api/pupils')).status).toBe(200);
    const log = (await pool.query(`SELECT user_id FROM audit_log WHERE action='demo login'`)).rows;
    expect(log).toHaveLength(1);
    expect(log[0].user_id).toBe(w.users.bursar1);
  });
});
