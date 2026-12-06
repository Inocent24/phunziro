import { beforeEach, describe, expect, it } from 'vitest';
import { PHONES, pool } from './helpers';
import { as, assessment, mark, World2, world2 } from './p2helpers';

let w: World2;
let upper: string; // a Form 2 pupil in the final class
beforeEach(async () => {
  w = await world2();
  upper = (await pool.query(`INSERT INTO pupils(school_id, campus_id, admission_no, first_name, last_name, sex, stream_id, admitted_on) VALUES ($1,$2,'1100','Una','Upper','female',$3,'2025-01-05') RETURNING id`,
    [w.sid, w.c1, w.streams.c1f2])).rows[0].id;
});
const streamOf = async (id: string) => (await pool.query('SELECT stream_id, status, left_on FROM pupils WHERE id=$1', [id])).rows[0];

describe('promotion', () => {
  it('previews each stream against the next class, same stream name; the last class graduates', async () => {
    const h = await as(PHONES.head1);
    const pv = (await h.get('/api/promotion/preview')).body;
    const f1 = pv.plan.find((p: any) => p.from_stream_id === w.streams.c1f1);
    const f2 = pv.plan.find((p: any) => p.from_stream_id === w.streams.c1f2);
    expect(f1).toMatchObject({ to_stream_id: w.streams.c1f2, is_final: false });
    expect(f1.pupils).toHaveLength(3);
    expect(f2).toMatchObject({ to_stream_id: null, is_final: true });
    expect(pv.already_run).toBeNull();
    expect((await (await as(PHONES.bursar1)).get('/api/promotion/preview')).status).toBe(403);
    expect((await (await as(PHONES.teacher1)).get('/api/promotion/preview')).status).toBe(403);
    expect((await (await as(PHONES.owner)).get('/api/promotion/preview')).status).toBe(400); // owner must choose a campus
    expect((await (await as(PHONES.owner)).get(`/api/promotion/preview?campus_id=${w.c1}`)).status).toBe(200);
    expect((await h.get(`/api/promotion/preview?campus_id=${w.c2}`)).status).toBe(403);
  });
  it('moves streams, graduates the final class, keeps excluded pupils, audits, and keeps the old term results', async () => {
    const e = await assessment(w, w.sEng, 'Exam', 100, 100); await mark(e, w.pupils.a, 70);
    const h = await as(PHONES.head1);
    const r = await h.post('/api/promotion/confirm').send({
      mappings: [{ from_stream_id: w.streams.c1f1, to_stream_id: w.streams.c1f2 }, { from_stream_id: w.streams.c1f2, to_stream_id: null }],
      excluded_pupil_ids: [w.pupils.b],
    });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ moved: 2, graduated: 1, stayed: 1 });
    expect((await streamOf(w.pupils.a)).stream_id).toBe(w.streams.c1f2);
    expect((await streamOf(w.pupils.c)).stream_id).toBe(w.streams.c1f2);
    expect((await streamOf(w.pupils.b)).stream_id).toBe(w.streams.c1f1); // repeater
    expect(await streamOf(upper)).toMatchObject({ status: 'graduated', stream_id: w.streams.c1f2, left_on: '2026-11-26' });
    expect((await streamOf(w.pupils.z)).stream_id).toBe(w.streams.c2f1); // other campus untouched
    // nobody was moved twice (Form 1 pupils did not graduate on the way)
    expect((await streamOf(w.pupils.a)).status).toBe('active');
    expect((await pool.query(`SELECT COUNT(*)::int AS n FROM pupils`)).rows[0].n).toBe(5); // nothing deleted
    const aud = (await pool.query(`SELECT user_id, after FROM audit_log WHERE action='promotion.run'`)).rows;
    expect(aud).toHaveLength(1);
    expect(aud[0].after.moves).toHaveLength(3);
    // Alice's Form 1 history is kept
    const hist = (await h.get(`/api/pupils/${w.pupils.a}/history`)).body;
    expect(hist.terms.map((t: any) => [t.term.number, t.class_name, t.average])).toEqual([[2, 'Form 1', 70]]);
    // the same campus cannot be promoted twice for the same year
    const again = await h.post('/api/promotion/confirm').send({ mappings: [{ from_stream_id: w.streams.c1f1, to_stream_id: w.streams.c1f2 }] });
    expect(again.status).toBe(409);
  });
  it('all in one transaction: a failure part-way leaves everything as it was', async () => {
    await pool.query(`
      CREATE OR REPLACE FUNCTION boom() RETURNS trigger AS $$ BEGIN
        IF (SELECT COUNT(*) FROM pupil_stream_history WHERE started_on='2026-11-26') + (SELECT COUNT(*) FROM pupils WHERE left_on='2026-11-26') >= 2 THEN RAISE EXCEPTION 'boom'; END IF;
        RETURN NEW; END $$ LANGUAGE plpgsql`);
    await pool.query('CREATE TRIGGER boom BEFORE UPDATE ON pupils FOR EACH ROW EXECUTE FUNCTION boom()');
    try {
      const h = await as(PHONES.head1);
      const r = await h.post('/api/promotion/confirm').send({
        mappings: [{ from_stream_id: w.streams.c1f1, to_stream_id: w.streams.c1f2 }, { from_stream_id: w.streams.c1f2, to_stream_id: null }], excluded_pupil_ids: [],
      });
      expect(r.status).toBe(500);
    } finally {
      await pool.query('DROP TRIGGER boom ON pupils'); await pool.query('DROP FUNCTION boom()');
    }
    for (const p of [w.pupils.a, w.pupils.b, w.pupils.c]) expect((await streamOf(p)).stream_id).toBe(w.streams.c1f1);
    expect(await streamOf(upper)).toMatchObject({ status: 'active', stream_id: w.streams.c1f2, left_on: null });
    expect((await pool.query('SELECT COUNT(*)::int AS n FROM promotion_runs')).rows[0].n).toBe(0);
    expect((await pool.query(`SELECT COUNT(*)::int AS n FROM audit_log WHERE action='promotion.run'`)).rows[0].n).toBe(0);
    expect((await pool.query(`SELECT COUNT(*)::int AS n FROM pupil_stream_history WHERE started_on='2026-11-26'`)).rows[0].n).toBe(0);
  });
  it('rejects a class from another campus and a class promoted into itself', async () => {
    const h = await as(PHONES.head1);
    expect((await h.post('/api/promotion/confirm').send({ mappings: [{ from_stream_id: w.streams.c1f1, to_stream_id: w.streams.c2f1 }] })).status).toBe(400);
    expect((await h.post('/api/promotion/confirm').send({ mappings: [{ from_stream_id: w.streams.c1f1, to_stream_id: w.streams.c1f1 }] })).status).toBe(400);
  });
});

describe('promotion with other class structures', () => {
  const addClasses = async (names: string[], level: string, sortFrom: number) => {
    const out: { name: string; stream: string; pupil: string }[] = [];
    for (const [i, name] of names.entries()) {
      const cls = (await pool.query(`INSERT INTO classes(school_id, name, level, sort_order) VALUES ($1,$2,$3,$4) RETURNING id`, [w.sid, name, level, sortFrom + i])).rows[0].id;
      const stream = (await pool.query(`INSERT INTO streams(school_id, campus_id, class_id, name) VALUES ($1,$2,$3,'A') RETURNING id`, [w.sid, w.c1, cls])).rows[0].id;
      const pupil = (await pool.query(`INSERT INTO pupils(school_id, campus_id, admission_no, first_name, last_name, sex, stream_id, admitted_on) VALUES ($1,$2,$3,$4,'X','male',$5,'2025-01-05') RETURNING id`,
        [w.sid, w.c1, `9${sortFrom}${i}`, name.replace(' ', ''), stream])).rows[0].id;
      out.push({ name, stream, pupil });
    }
    return out;
  };
  const run = async (plan: any[]) => {
    const h = await as(PHONES.head1);
    const r = await h.post('/api/promotion/confirm').send({
      mappings: plan.map((p) => ({ from_stream_id: p.from_stream_id, to_stream_id: p.is_final ? null : p.to_stream_id })).filter((m) => m.from_stream_id), excluded_pupil_ids: [],
    });
    expect(r.status).toBe(200);
    return r.body;
  };
  it('a school with Form 1 to Form 6: Form 4 moves to Form 5 and Form 6 graduates', async () => {
    // the test school already has Form 1-2 (sort 1-2) as streams; add Form 3-6
    const extra = await addClasses(['Form 3', 'Form 4', 'Form 5', 'Form 6'], 'secondary', 3);
    const h = await as(PHONES.head1);
    const pv = (await h.get('/api/promotion/preview')).body;
    const of = (name: string) => pv.plan.find((p: any) => p.class_name === name && p.stream_name === 'A');
    expect(of('Form 4').to_stream_id).toBe(extra[2].stream);
    expect(of('Form 5').to_stream_id).toBe(extra[3].stream);
    expect(of('Form 6')).toMatchObject({ is_final: true, to_stream_id: null });
    expect(of('Form 2')).toMatchObject({ is_final: false, to_stream_id: extra[0].stream }); // Form 2 -> Form 3
    expect(of('Form 5').is_final).toBe(false);
    await run(pv.plan);
    expect((await streamOf(extra[1].pupil)).stream_id).toBe(extra[2].stream);
    expect((await streamOf(extra[3].pupil)).status).toBe('graduated');
    expect((await streamOf(extra[2].pupil)).stream_id).toBe(extra[3].stream);
  });
  it('a primary school with Standard 1 to Standard 6: Standard 6 graduates, and levels do not mix', async () => {
    const std = await addClasses(['Standard 1', 'Standard 2', 'Standard 3', 'Standard 4', 'Standard 5', 'Standard 6'], 'primary', 1);
    const h = await as(PHONES.head1);
    const pv = (await h.get('/api/promotion/preview')).body;
    const of = (name: string) => pv.plan.find((p: any) => p.class_name === name);
    expect(of('Standard 3').to_stream_id).toBe(std[3].stream);
    expect(of('Standard 6')).toMatchObject({ is_final: true, to_stream_id: null });
    // the secondary classes (Form 1-2) are a separate level: Form 2 is final there, never promoted into a Standard
    expect(of('Form 2')).toMatchObject({ is_final: true, to_stream_id: null });
    await run(pv.plan);
    expect((await streamOf(std[5].pupil)).status).toBe('graduated');
    expect((await streamOf(std[4].pupil)).stream_id).toBe(std[5].stream);
  });
  it('a class added later (Form 5) gets no scheme by name and the sheet still works', async () => {
    const extra = await addClasses(['Form 5'], 'secondary', 5);
    const cls = (await pool.query('SELECT grading_scheme_id FROM classes WHERE name=$1', ['Form 5'])).rows[0];
    expect(cls.grading_scheme_id).toBeNull();
    const h = await as(PHONES.head1);
    const sheet = await h.get(`/api/results?stream_id=${extra[0].stream}`);
    expect(sheet.status).toBe(200);
    expect(sheet.body.scheme).toBeNull();
  });
});
