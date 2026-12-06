import { beforeEach, describe, expect, it } from 'vitest';
import { PHONES, pool } from './helpers';
import { as, P2, randomUUID, ts, World2, world2 } from './p2helpers';

let w: World2;
beforeEach(async () => { w = await world2(); });
const rows = (statuses: Record<string, string>, base = 0) =>
  Object.entries(statuses).map(([pupil_id, status]) => ({ client_uuid: randomUUID(), pupil_id, status, client_ts: ts(base) }));
const save = (a: any, date: string, statuses: Record<string, string>, base = 0) =>
  a.post('/api/attendance').send({ stream_id: w.streams.c1f1, date, rows: rows(statuses, base) });
const count = async () => (await pool.query('SELECT COUNT(*)::int AS n FROM attendance')).rows[0].n;

describe('attendance permissions', () => {
  it('the class teacher takes the register and sees it again', async () => {
    const t = await as(PHONES.teacher1);
    const reg = await t.get(`/api/attendance/register?stream_id=${w.streams.c1f1}`);
    expect(reg.status).toBe(200);
    expect(reg.body.pupils).toHaveLength(3);
    expect(reg.body.taken).toBe(false);
    const r = await save(t, '2026-11-26', { [w.pupils.a]: 'present', [w.pupils.b]: 'absent', [w.pupils.c]: 'late' });
    expect(r.status).toBe(200);
    expect(r.body.saved).toBe(3);
    const again = await t.get(`/api/attendance/register?stream_id=${w.streams.c1f1}&date=2026-11-26`);
    expect(again.body.taken).toBe(true);
    expect(again.body.pupils.find((p: any) => p.id === w.pupils.b).status).toBe('absent');
  });
  it('a teacher of one subject in the stream may mark; a teacher who teaches nothing there may not', async () => {
    expect((await save(await as(P2.teacherB), '2026-11-26', { [w.pupils.a]: 'present' })).status).toBe(200);
    await pool.query('UPDATE stream_subjects SET teacher_id=NULL WHERE id=$1', [w.sMat]);
    expect((await save(await as(P2.teacherB), '2026-11-26', { [w.pupils.b]: 'present' })).status).toBe(403);
  });
  it('another campus teacher gets 404, another campus head cannot see it either, own head and owner can', async () => {
    const z = await as(P2.teacherZ);
    expect((await z.get(`/api/attendance/register?stream_id=${w.streams.c1f1}`)).status).toBe(404);
    expect((await save(z, '2026-11-26', { [w.pupils.a]: 'present' })).status).toBe(404);
    expect(await count()).toBe(0);
    expect((await save(await as(PHONES.head1), '2026-11-26', { [w.pupils.a]: 'present' })).status).toBe(200);
    expect((await save(await as(PHONES.owner), '2026-11-26', { [w.pupils.b]: 'present' })).status).toBe(200);
    expect((await save(await as(PHONES.bursar1), '2026-11-26', { [w.pupils.c]: 'present' })).status).toBe(403);
  });
  it('a teacher may edit today and yesterday but not a 3-day-old date; the head may; nobody may use a future date', async () => {
    const t = await as(PHONES.teacher1);
    expect((await save(t, '2026-11-25', { [w.pupils.a]: 'absent' })).status).toBe(200);
    expect((await save(t, '2026-11-23', { [w.pupils.a]: 'absent' })).status).toBe(403);
    expect((await save(t, '2026-11-27', { [w.pupils.a]: 'absent' })).status).toBe(403);
    expect((await t.get(`/api/attendance/register?stream_id=${w.streams.c1f1}&date=2026-11-23`)).body.can_edit).toBe(false);
    const h = await as(PHONES.head1);
    expect((await save(h, '2026-11-23', { [w.pupils.a]: 'absent' })).status).toBe(200);
    expect((await save(h, '2026-11-27', { [w.pupils.a]: 'absent' })).status).toBe(403);
    expect((await pool.query(`SELECT COUNT(*)::int AS n FROM attendance WHERE date='2026-11-23'`)).rows[0].n).toBe(1);
  });
  it('a pupil from another class cannot be slipped into the save', async () => {
    const t = await as(PHONES.teacher1);
    expect((await save(t, '2026-11-26', { [w.pupils.z]: 'absent' })).status).toBe(400);
  });
  it('switching the module off gives 403 on every attendance route', async () => {
    await (await as(PHONES.owner)).put('/api/modules/attendance').send({ enabled: false });
    const t = await as(PHONES.teacher1);
    expect((await t.get(`/api/attendance/register?stream_id=${w.streams.c1f1}`)).status).toBe(403);
    expect((await save(t, '2026-11-26', { [w.pupils.a]: 'present' })).status).toBe(403);
    expect((await t.post('/api/attendance/sync').send({ rows: [] })).status).toBe(403);
    expect((await t.get('/api/attendance/absences')).status).toBe(403);
    expect((await t.get(`/api/pupils/${w.pupils.a}/attendance`)).status).toBe(403);
    expect((await (await as(PHONES.owner)).get('/api/attendance/pattern')).status).toBe(403);
  });
});

describe('attendance upsert', () => {
  it('saving twice keeps one row per pupil and day; the later save changes the status', async () => {
    const t = await as(PHONES.teacher1);
    await save(t, '2026-11-26', { [w.pupils.a]: 'absent' }, 0);
    const r2 = await save(t, '2026-11-26', { [w.pupils.a]: 'present' }, 1000);
    expect(r2.body.saved).toBe(1);
    expect(await count()).toBe(1);
    expect((await pool.query('SELECT status FROM attendance')).rows[0].status).toBe('present');
    const audits = (await pool.query(`SELECT after FROM audit_log WHERE action='attendance.save' ORDER BY id`)).rows;
    expect(audits).toHaveLength(2);
    expect(audits[1].after.changes[0]).toMatchObject({ before: 'absent', after: 'present' });
  });
  it('the same client_uuid again is a no-op', async () => {
    const t = await as(PHONES.teacher1);
    const body = { stream_id: w.streams.c1f1, date: '2026-11-26', rows: rows({ [w.pupils.a]: 'absent' }) };
    expect((await t.post('/api/attendance').send(body)).body.saved).toBe(1);
    const again = await t.post('/api/attendance').send(body);
    expect(again.body).toMatchObject({ saved: 0, skipped: 1 });
    expect(await count()).toBe(1);
    expect((await pool.query(`SELECT COUNT(*)::int AS n FROM audit_log WHERE action='attendance.save'`)).rows[0].n).toBe(1);
  });
});

describe('attendance reports', () => {
  it('absences by stream, pupil percentage, and the pattern list', async () => {
    const h = await as(PHONES.head1);
    // 5 school days in Term 2 for Alice (1 absent = 80%), Bella perfect, Cara 4/5 present+late
    const days = ['2026-11-16', '2026-11-17', '2026-11-18', '2026-11-19', '2026-11-20'];
    for (const [i, d] of days.entries()) {
      await save(h, d, { [w.pupils.a]: i === 2 ? 'absent' : 'present', [w.pupils.b]: 'present', [w.pupils.c]: i === 0 ? 'late' : 'present' });
    }
    await save(h, '2026-11-26', { [w.pupils.a]: 'absent', [w.pupils.b]: 'excused', [w.pupils.c]: 'present' });
    const abs = (await h.get('/api/attendance/absences')).body;
    const s = abs.streams.find((x: any) => x.stream_id === w.streams.c1f1);
    expect(s.away.map((x: any) => x.status).sort()).toEqual(['absent', 'excused']);
    expect(abs.streams.find((x: any) => x.stream_id === w.streams.c1f2).taken).toBe(false);
    const prof = (await h.get(`/api/pupils/${w.pupils.a}/attendance`)).body;
    expect(prof).toMatchObject({ present: 4, absent: 2, percent: 66.7 });
    const pat = (await h.get('/api/attendance/pattern?threshold=90')).body;
    expect(pat.pupils.map((p: any) => [p.name, p.percent])).toEqual([['Alice Tester', 66.7], ['Bella Tester', 83.3]]); // excused counts as away
    expect((await h.get('/api/attendance/pattern?threshold=80')).body.pupils.map((p: any) => p.name)).toEqual(['Alice Tester']);
    expect((await h.get('/api/attendance/pattern?threshold=90&min_days=10')).body.pupils).toEqual([]);
    // a teacher sees only their own streams
    expect((await (await as(PHONES.teacher1)).get('/api/attendance/absences')).body.streams.map((x: any) => x.stream_id)).toEqual([w.streams.c1f1]);
    expect((await (await as(P2.teacherZ)).get('/api/attendance/absences')).body.streams).toEqual([]);
  });
});
