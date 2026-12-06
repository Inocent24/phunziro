import { beforeEach, describe, expect, it } from 'vitest';
import { PHONES, pool } from './helpers';
import { as, assessment, mark, P2, randomUUID, ts, World2, world2 } from './p2helpers';
import { buildSheet } from '../src/results';

let w: World2;
beforeEach(async () => { w = await world2(); });
const put = (a: any, aid: string, scores: Record<string, number | null>, base = 0) =>
  a.post(`/api/assessments/${aid}/marks`).send({ rows: Object.entries(scores).map(([pupil_id, score]) => ({ client_uuid: randomUUID(), pupil_id, score, client_ts: ts(base) })) });

describe('mark entry permissions', () => {
  it('only the subject teacher (or head/owner) enters marks; the class teacher and others cannot', async () => {
    const aid = await assessment(w, w.sMat, 'Test 1', 20, 20); // Maths: teacher B
    expect((await put(await as(PHONES.teacher1), aid, { [w.pupils.a]: 10 })).status).toBe(403); // class teacher, but not the Maths teacher
    expect((await put(await as(P2.teacherZ), aid, { [w.pupils.a]: 10 })).status).toBe(404);
    expect((await put(await as(PHONES.bursar1), aid, { [w.pupils.a]: 10 })).status).toBe(403);
    expect((await put(await as(P2.teacherB), aid, { [w.pupils.a]: 10 })).status).toBe(200);
    expect((await put(await as(PHONES.head1), aid, { [w.pupils.b]: 11 })).status).toBe(200);
    expect((await put(await as(PHONES.owner), aid, { [w.pupils.c]: 12 })).status).toBe(200);
    expect((await pool.query('SELECT COUNT(*)::int AS n FROM marks')).rows[0].n).toBe(3);
  });
  it('the class teacher can read the grid but not edit it', async () => {
    const t = await as(PHONES.teacher1);
    const g = await t.get(`/api/stream-subjects/${w.sMat}/grid`);
    expect(g.status).toBe(200);
    expect(g.body.can_edit).toBe(false);
    expect((await (await as(P2.teacherZ)).get(`/api/stream-subjects/${w.sMat}/grid`)).status).toBe(404);
  });
  it('only the subject teacher creates tests', async () => {
    const body = { name: 'Test 1', kind: 'test', max_mark: 20, weight: 20 };
    expect((await (await as(PHONES.teacher1)).post(`/api/stream-subjects/${w.sMat}/assessments`).send(body)).status).toBe(403);
    expect((await (await as(P2.teacherB)).post(`/api/stream-subjects/${w.sMat}/assessments`).send(body)).status).toBe(201);
    expect((await (await as(P2.teacherB)).post(`/api/stream-subjects/${w.sMat}/assessments`).send(body)).status).toBe(409);
  });
  it('the marks module off gives 403', async () => {
    await (await as(PHONES.owner)).put('/api/modules/marks').send({ enabled: false });
    expect((await (await as(P2.teacherB)).get(`/api/stream-subjects/${w.sMat}/grid`)).status).toBe(403);
    expect((await (await as(P2.teacherB)).post('/api/marks/sync').send({ rows: [] })).status).toBe(403);
  });
});

describe('mark validation and upsert', () => {
  it('accepts 0..max and blanks, refuses outside the range, and saves nothing when one row is bad', async () => {
    const aid = await assessment(w, w.sMat, 'Test 1', 20, 20);
    const t = await as(P2.teacherB);
    expect((await put(t, aid, { [w.pupils.a]: 20, [w.pupils.b]: 0, [w.pupils.c]: null })).status).toBe(200);
    expect((await pool.query('SELECT score::float AS s FROM marks ORDER BY score NULLS LAST')).rows.map((r) => r.s)).toEqual([0, 20, null]);
    expect((await put(t, aid, { [w.pupils.a]: 20.5 })).status).toBe(400);
    expect((await put(t, aid, { [w.pupils.a]: -1 })).status).toBe(400);
    expect((await put(t, aid, { [w.pupils.a]: 12.345 })).status).toBe(400);
    const mixed = await put(t, aid, { [w.pupils.a]: 5, [w.pupils.b]: 99 });
    expect(mixed.status).toBe(400);
    expect((await pool.query(`SELECT score::float AS s FROM marks WHERE pupil_id=$1`, [w.pupils.a])).rows[0].s).toBe(20); // unchanged
    expect((await put(t, aid, { [w.pupils.z]: 5 })).status).toBe(400); // pupil from another class
  });
  it('saving again updates in place: one row per test and pupil, audited with before and after', async () => {
    const aid = await assessment(w, w.sMat, 'Test 1', 20, 20);
    const t = await as(P2.teacherB);
    await put(t, aid, { [w.pupils.a]: 10 }, 0);
    await put(t, aid, { [w.pupils.a]: 14 }, 1000);
    expect((await pool.query('SELECT COUNT(*)::int AS n FROM marks')).rows[0].n).toBe(1);
    const a = (await pool.query(`SELECT after FROM audit_log WHERE action='marks.save' ORDER BY id`)).rows;
    expect(a[1].after.changes[0]).toMatchObject({ before: 10, after: 14 });
  });
  it('the same client_uuid again is a no-op', async () => {
    const aid = await assessment(w, w.sMat, 'Test 1', 20, 20);
    const t = await as(P2.teacherB);
    const body = { rows: [{ client_uuid: randomUUID(), pupil_id: w.pupils.a, score: 10, client_ts: ts() }] };
    expect((await t.post(`/api/assessments/${aid}/marks`).send(body)).body.saved).toBe(1);
    expect((await t.post(`/api/assessments/${aid}/marks`).send(body)).body).toMatchObject({ saved: 0, skipped: 1 });
    expect((await pool.query('SELECT COUNT(*)::int AS n FROM marks')).rows[0].n).toBe(1);
  });
  it('lowering max_mark below an existing mark is refused', async () => {
    const aid = await assessment(w, w.sMat, 'Test 1', 20, 20);
    await put(await as(P2.teacherB), aid, { [w.pupils.a]: 18 });
    expect((await (await as(P2.teacherB)).patch(`/api/assessments/${aid}`).send({ max_mark: 15 })).status).toBe(409);
  });
});

describe('term result per subject', () => {
  it('weighted % over the term, blanks ignored and weights renormalised; nothing is stored', async () => {
    const t1 = await assessment(w, w.sMat, 'Test 1', 20, 20);
    const t2 = await assessment(w, w.sMat, 'Test 2', 30, 20);
    const ex = await assessment(w, w.sMat, 'Exam', 100, 60);
    await mark(t1, w.pupils.a, 15); await mark(t2, w.pupils.a, 20); await mark(ex, w.pupils.a, 60);   // 64.33
    await mark(t1, w.pupils.b, 15); await mark(t2, w.pupils.b, 20); await mark(ex, w.pupils.b, null);  // exam missed -> 70.83
    await mark(t1, w.pupils.c, 20); // only test 1 -> 100
    const sheet = await buildSheet(pool, w.sid, w.streams.c1f1, w.t2);
    const pct = (id: string) => sheet.pupils.find((p) => p.id === id)!.subjects[w.maths].percent;
    expect(pct(w.pupils.a)).toBe(64.3);
    expect(pct(w.pupils.b)).toBe(70.8);
    expect(pct(w.pupils.c)).toBe(100);
    const g = (await (await as(P2.teacherB)).get(`/api/stream-subjects/${w.sMat}/grid`)).body;
    expect(g.pupils.find((p: any) => p.id === w.pupils.a)).toMatchObject({ percent: 64.3, grade: 'B' });
  });
});
