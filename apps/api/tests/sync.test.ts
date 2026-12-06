import { beforeEach, describe, expect, it } from 'vitest';
import { PHONES, pool } from './helpers';
import { as, assessment, P2, randomUUID, ts, World2, world2 } from './p2helpers';

let w: World2;
beforeEach(async () => { w = await world2(); });

describe('offline sync: attendance', () => {
  const batch = () => ['present', 'absent', 'late'].map((status, i) => ({
    client_uuid: randomUUID(), pupil_id: [w.pupils.a, w.pupils.b, w.pupils.c][i], date: '2026-11-26', status, client_ts: ts(-1000 + i),
  }));
  it('the same batch twice gives no duplicates and changes nothing the second time', async () => {
    const t = await as(PHONES.teacher1);
    const rows = batch();
    const first = await t.post('/api/attendance/sync').send({ rows });
    expect(first.body).toMatchObject({ saved: 3, skipped: 0, rejected: [] });
    const second = await t.post('/api/attendance/sync').send({ rows });
    expect(second.body).toMatchObject({ saved: 0, skipped: 3, rejected: [] });
    expect((await pool.query('SELECT COUNT(*)::int AS n FROM attendance')).rows[0].n).toBe(3);
    expect((await pool.query(`SELECT COUNT(*)::int AS n FROM audit_log WHERE action='attendance.save'`)).rows[0].n).toBe(1);
  });
  it('last write wins by client timestamp, whatever order the phones sync in', async () => {
    const t = await as(PHONES.teacher1);
    const older = { client_uuid: randomUUID(), pupil_id: w.pupils.a, date: '2026-11-26', status: 'absent', client_ts: ts(-5000) };
    const newer = { client_uuid: randomUUID(), pupil_id: w.pupils.a, date: '2026-11-26', status: 'present', client_ts: ts(-1000) };
    await t.post('/api/attendance/sync').send({ rows: [newer] });
    const late = await t.post('/api/attendance/sync').send({ rows: [older] });
    expect(late.body).toMatchObject({ saved: 0, skipped: 1 });
    expect((await pool.query('SELECT status FROM attendance')).rows).toEqual([{ status: 'present' }]);
    const newest = { client_uuid: randomUUID(), pupil_id: w.pupils.a, date: '2026-11-26', status: 'late', client_ts: ts(-500) };
    expect((await t.post('/api/attendance/sync').send({ rows: [newest] })).body.saved).toBe(1);
    expect((await pool.query('SELECT status FROM attendance')).rows).toEqual([{ status: 'late' }]);
  });
  it('a phone clock set in the future cannot win forever', async () => {
    const t = await as(PHONES.teacher1);
    const future = { client_uuid: randomUUID(), pupil_id: w.pupils.a, date: '2026-11-26', status: 'absent', client_ts: new Date('2030-01-01T00:00:00Z').toISOString() };
    await t.post('/api/attendance/sync').send({ rows: [future] });
    const later = { client_uuid: randomUUID(), pupil_id: w.pupils.a, date: '2026-11-26', status: 'present', client_ts: ts(0) };
    // same moment as "now" (the cap), arrives later: it wins on a tie
    expect((await t.post('/api/attendance/sync').send({ rows: [later] })).body.saved).toBe(1);
  });
  it('rows that are not allowed come back as rejected and the good ones are still saved', async () => {
    const t = await as(PHONES.teacher1);
    const rows = [
      { client_uuid: randomUUID(), pupil_id: w.pupils.a, date: '2026-11-26', status: 'present', client_ts: ts() },
      { client_uuid: randomUUID(), pupil_id: w.pupils.b, date: '2026-11-20', status: 'present', client_ts: ts() }, // too old for a teacher
      { client_uuid: randomUUID(), pupil_id: w.pupils.z, date: '2026-11-26', status: 'present', client_ts: ts() }, // other campus
    ];
    const r = (await t.post('/api/attendance/sync').send({ rows })).body;
    expect(r.saved).toBe(1);
    expect(r.rejected.map((x: any) => x.client_uuid).sort()).toEqual([rows[1].client_uuid, rows[2].client_uuid].sort());
  });
});

describe('offline sync: marks', () => {
  it('the same batch twice gives no duplicates; last write wins', async () => {
    const aid = await assessment(w, w.sMat, 'Test 1', 20, 20);
    const t = await as(P2.teacherB);
    const mk = (pupil: string, score: number | null, at: number) => ({ client_uuid: randomUUID(), assessment_id: aid, pupil_id: pupil, score, client_ts: ts(at) });
    const rows = [mk(w.pupils.a, 11, -10000), mk(w.pupils.b, 12, -10000), mk(w.pupils.c, null, -10000)];
    expect((await t.post('/api/marks/sync').send({ rows })).body).toMatchObject({ saved: 3, skipped: 0 });
    expect((await t.post('/api/marks/sync').send({ rows })).body).toMatchObject({ saved: 0, skipped: 3 });
    expect((await pool.query('SELECT COUNT(*)::int AS n FROM marks')).rows[0].n).toBe(3);
    // a correction made later on another phone wins; an older one arriving afterwards does not
    expect((await t.post('/api/marks/sync').send({ rows: [mk(w.pupils.a, 15, -2000)] })).body.saved).toBe(1);
    expect((await t.post('/api/marks/sync').send({ rows: [mk(w.pupils.a, 5, -5000)] })).body.skipped).toBe(1);
    expect((await pool.query('SELECT score::float AS s FROM marks WHERE pupil_id=$1', [w.pupils.a])).rows[0].s).toBe(15);
  });
  it('a bad mark and a wrong teacher are rejected per row', async () => {
    const aid = await assessment(w, w.sMat, 'Test 1', 20, 20);
    const row = (pupil: string, score: number) => ({ client_uuid: randomUUID(), assessment_id: aid, pupil_id: pupil, score, client_ts: ts() });
    const r = (await (await as(P2.teacherB)).post('/api/marks/sync').send({ rows: [row(w.pupils.a, 10), row(w.pupils.b, 25)] })).body;
    expect(r.saved).toBe(1);
    expect(r.rejected).toHaveLength(1);
    const r2 = (await (await as(PHONES.teacher1)).post('/api/marks/sync').send({ rows: [row(w.pupils.c, 10)] })).body;
    expect(r2.saved).toBe(0);
    expect(r2.rejected[0].status).toBe(403);
  });
});
