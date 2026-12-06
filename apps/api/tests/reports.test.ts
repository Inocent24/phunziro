import { beforeEach, describe, expect, it } from 'vitest';
import { PHONES, pool } from './helpers';
import { as, assessment, mark, P2, World2, world2 } from './p2helpers';

let w: World2;
beforeEach(async () => { w = await world2(); });

/** Term 2: Alice 80/60, Bella 70/60, Cara 70/60 -> averages 70, 65, 65. Term 1: Alice 50/50 (avg 50). */
async function marks() {
  const e = await assessment(w, w.sEng, 'Exam', 100, 100), m = await assessment(w, w.sMat, 'Exam', 100, 100);
  for (const [p, en, ma] of [[w.pupils.a, 80, 60], [w.pupils.b, 70, 60], [w.pupils.c, 70, 60]] as const) { await mark(e, p, en); await mark(m, p, ma); }
  const e1 = await assessment(w, w.sEng, 'T1 Exam', 100, 100, w.t1), m1 = await assessment(w, w.sMat, 'T1 Exam', 100, 100, w.t1);
  await mark(e1, w.pupils.a, 50); await mark(m1, w.pupils.a, 50);
}

describe('results sheet', () => {
  it('positions share on ties (1, 2, 2), subject means, class mean and change since last term', async () => {
    await marks();
    const sheet = (await (await as(PHONES.teacher1)).get(`/api/results?stream_id=${w.streams.c1f1}`)).body;
    const by = Object.fromEntries(sheet.pupils.map((p: any) => [p.name.split(' ')[0], p]));
    expect([by.Alice.position, by.Bella.position, by.Cara.position]).toEqual([1, 2, 2]);
    expect(by.Alice).toMatchObject({ average: 70, total: 140, prev_average: 50, change: 20 });
    expect(by.Bella.change).toBeNull();
    expect(by.Alice.subjects[w.english]).toMatchObject({ percent: 80, grade: 'A', position: 1 });
    expect(by.Bella.subjects[w.english].position).toBe(2);
    expect(sheet.subjects.map((s: any) => [s.name, s.mean])).toEqual([['English', 73.3], ['Mathematics', 60]]);
    expect(sheet.class_mean).toBe(66.7);
    expect(sheet.scheme.name).toMatch(/Junior/);
  });
  it('only people who teach the class (or head/owner) can open it', async () => {
    expect((await (await as(P2.teacherB)).get(`/api/results?stream_id=${w.streams.c1f1}`)).status).toBe(200);
    expect((await (await as(P2.teacherZ)).get(`/api/results?stream_id=${w.streams.c1f1}`)).status).toBe(404);
    expect((await (await as(PHONES.bursar1)).get(`/api/results?stream_id=${w.streams.c1f1}`)).status).toBe(403);
    expect((await (await as(PHONES.teacher1)).get(`/api/results?stream_id=${w.streams.c1f2}`)).status).toBe(403);
  });
  it('MSCE ranking uses best six points with the compulsory subject', async () => {
    await marks();
    const sch = (await pool.query(`SELECT id FROM grading_schemes WHERE name LIKE 'Senior%'`)).rows[0].id;
    await pool.query('UPDATE classes SET grading_scheme_id=$1 WHERE id=$2', [sch, w.f1]);
    // with only 2 subjects nobody has six, so nobody is ranked
    let sheet = (await (await as(PHONES.head1)).get(`/api/results?stream_id=${w.streams.c1f1}`)).body;
    expect(sheet.scheme.ranking_method).toBe('best_six_points');
    expect(sheet.pupils.every((p: any) => p.position === null)).toBe(true);
    await pool.query('UPDATE grading_schemes SET best_n=2, compulsory_subject_id=$2 WHERE id=$1', [sch, w.english]);
    sheet = (await (await as(PHONES.head1)).get(`/api/results?stream_id=${w.streams.c1f1}`)).body;
    const by = Object.fromEntries(sheet.pupils.map((p: any) => [p.name.split(' ')[0], p]));
    expect(by.Alice).toMatchObject({ points: 1 + 4, position: 1 }); // English 80 -> 1, Maths 60 -> 4
    expect(by.Bella).toMatchObject({ points: 2 + 4, position: 2 }); // 70 -> 2
  });
});

describe('report comments', () => {
  it('the class teacher writes theirs, the head and owner write the head comment, nobody writes the other', async () => {
    const body = (extra: any) => ({ pupil_id: w.pupils.a, term_id: w.t2, ...extra });
    const t = await as(PHONES.teacher1);
    expect((await t.put('/api/report-comments').send(body({ class_teacher_comment: 'Works hard.' }))).status).toBe(200);
    expect((await t.put('/api/report-comments').send(body({ head_comment: 'Good.' }))).status).toBe(403);
    expect((await (await as(P2.teacherB)).put('/api/report-comments').send(body({ class_teacher_comment: 'x' }))).status).toBe(403);
    const h = await as(PHONES.head1);
    expect((await h.put('/api/report-comments').send(body({ head_comment: 'Keep going.' }))).status).toBe(200);
    expect((await h.put('/api/report-comments').send(body({ class_teacher_comment: 'x' }))).status).toBe(403);
    const row = (await pool.query('SELECT class_teacher_comment, head_comment FROM report_comments')).rows;
    expect(row).toEqual([{ class_teacher_comment: 'Works hard.', head_comment: 'Keep going.' }]);
    const sheet = (await h.get(`/api/results?stream_id=${w.streams.c1f1}`)).body;
    expect(sheet.pupils.find((p: any) => p.id === w.pupils.a).head_comment).toBe('Keep going.');
  });
});

describe('report card hold until fees are cleared', () => {
  const owe = async () => {
    const item = await w.item(w.t2, w.f1, 'Tuition', 50000);
    void item;
    await (await as(PHONES.owner)).post('/api/bills/generate').send({ term_id: w.t2 }).catch(() => null);
  };
  async function bill() {
    // Alice owes MK 50,000; Bella has paid
    const b = await as(PHONES.bursar1);
    await w.item(w.t2, w.f1, 'Tuition', 50000);
    for (const p of [w.pupils.a, w.pupils.b, w.pupils.c]) await pool.query(`INSERT INTO bills(school_id, pupil_id, term_id, total) VALUES ($1,$2,$3,50000)`, [w.sid, p, w.t2]);
    for (const p of [w.pupils.a, w.pupils.b, w.pupils.c]) await pool.query(`INSERT INTO bill_lines(bill_id, kind, description, amount) SELECT id, 'item', 'Tuition', 50000 FROM bills WHERE pupil_id=$1`, [p]);
    const pay = await b.post(`/api/pupils/${w.pupils.b}/payments`).send({ amount: 50000, method: 'cash' });
    expect(pay.status).toBe(201);
    await b.post(`/api/pupils/${w.pupils.c}/payments`).send({ amount: 50000, method: 'cash' });
  }
  const cards = (a: any) => a.get(`/api/report-cards?stream_id=${w.streams.c1f1}`);
  it('OFF (the default): everyone sees every card', async () => {
    await marks(); await bill();
    const r = await cards(await as(PHONES.teacher1));
    expect(r.status).toBe(200);
    expect(r.body.cards.every((c: any) => c.held === false && c.subjects)).toBe(true);
    expect((await pool.query(`SELECT COUNT(*)::int AS n FROM audit_log WHERE action='report.hold_override'`)).rows[0].n).toBe(0);
  });
  it('ON: a teacher gets a held notice with the amount instead of the card; head and owner see it and the override is audited', async () => {
    await marks(); await bill();
    expect((await (await as(PHONES.owner)).patch('/api/school').send({ hold_reports_until_fees_cleared: true })).status).toBe(200);
    const t = (await cards(await as(PHONES.teacher1))).body.cards;
    const alice = t.find((c: any) => c.pupil_id === w.pupils.a);
    expect(alice).toMatchObject({ held: true, held_amount: 50000 });
    expect(alice.subjects).toBeUndefined();
    expect(t.find((c: any) => c.pupil_id === w.pupils.b).held).toBe(false);
    const h = (await cards(await as(PHONES.head1))).body.cards;
    const a2 = h.find((c: any) => c.pupil_id === w.pupils.a);
    expect(a2).toMatchObject({ held: false, override: true, held_amount: 50000 });
    expect(a2.subjects[w.english].percent).toBe(80);
    const aud = (await pool.query(`SELECT user_id, entity_id, after FROM audit_log WHERE action='report.hold_override'`)).rows;
    expect(aud).toHaveLength(1);
    expect(aud[0]).toMatchObject({ user_id: w.users.head1, entity_id: w.pupils.a });
    // the teacher's single-pupil request is also held
    const one = await (await as(PHONES.teacher1)).get(`/api/report-cards?pupil_id=${w.pupils.a}`);
    expect(one.body.cards[0].held).toBe(true);
  });
  void owe;
});

describe('leaving papers', () => {
  it('the transfer letter is only for a pupil who has left or transferred; history lists each term', async () => {
    await marks();
    const h = await as(PHONES.head1);
    expect((await h.get(`/api/pupils/${w.pupils.a}/transfer-letter`)).status).toBe(409);
    await h.post(`/api/pupils/${w.pupils.a}/status`).send({ status: 'transferred' });
    const letter = (await h.get(`/api/pupils/${w.pupils.a}/transfer-letter`)).body;
    expect(letter.pupil.status).toBe('transferred');
    expect(letter.latest_results).toMatchObject({ average: 70, position: 1 });
    expect((await (await as(PHONES.teacher1)).get(`/api/pupils/${w.pupils.a}/transfer-letter`)).status).toBe(403);
    const hist = (await h.get(`/api/pupils/${w.pupils.a}/history`)).body;
    expect(hist.terms.map((t: any) => [t.term.number, t.average])).toEqual([[1, 50], [2, 70]]);
    expect(hist.terms[0].class_name).toBe('Form 1');
  });
});
