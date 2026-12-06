import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { as, balanceOf, PHONES, pool, TODAY, world, World } from './helpers';
import { setClock } from '../src/clock';
import { computeBillLines } from '../src/feesCalc';

afterAll(() => setClock(null));

let w: World;
let boarding: string;
beforeEach(async () => {
  w = await world();
  // Term 1 fees (Form 1): 80,000. Term 2 fees: 100,000 + 20,000 compulsory; Boarding 50,000 and Transport 30,000 optional.
  await w.item(w.t1, w.f1, 'Tuition', 80000);
  await w.item(w.t2, w.f1, 'Tuition', 100000);
  await w.item(w.t2, w.f1, 'Development fund', 20000);
  boarding = await w.item(w.t2, w.f1, 'Boarding', 50000, true);
  await w.item(w.t2, w.f1, 'Transport', 30000, true);
});

const setCurrent = async (t: string) => { await pool.query('UPDATE terms SET is_current=false WHERE school_id=$1', [w.sid]); await pool.query('UPDATE terms SET is_current=true WHERE id=$1', [t]); };
/** Bill and part-pay Term 1, then move on to Term 2. */
async function closeTerm1(paid: Record<string, number>) {
  const o = await as(PHONES.owner);
  await setCurrent(w.t1);
  expect((await o.post('/api/bills/generate').send({})).body.created).toBe(3);
  for (const [pupil, amount] of Object.entries(paid)) {
    expect((await o.post(`/api/pupils/${pupil}/payments`).send({ amount, method: 'cash' })).status).toBe(201);
  }
  await setCurrent(w.t2);
}
const billLines = async (pupil: string, term: string) =>
  (await pool.query(`SELECT bl.kind, bl.description, bl.amount FROM bills b JOIN bill_lines bl ON bl.bill_id=b.id WHERE b.pupil_id=$1 AND b.term_id=$2 ORDER BY bl.sort`, [pupil, term])).rows;
const billTotal = async (pupil: string, term: string) =>
  Number((await pool.query('SELECT total FROM bills WHERE pupil_id=$1 AND term_id=$2', [pupil, term])).rows[0].total);

describe('fee maths', () => {
  it('pure: compulsory + optional - fixed and percent discounts + arrears', () => {
    const items = [
      { id: 'a', name: 'Tuition', amount: 100000, optional: false }, { id: 'b', name: 'Dev', amount: 20000, optional: false },
      { id: 'c', name: 'Boarding', amount: 50000, optional: true }, { id: 'd', name: 'Transport', amount: 30000, optional: true },
    ];
    const lines = computeBillLines({
      items, takenOptionalIds: new Set(['c']), arrears: 50000,
      discounts: [{ kind: 'bursary', fixed_amount: 10000, percent: null }, { kind: 'sibling', fixed_amount: null, percent: 10 }],
    });
    expect(lines.reduce((s, l) => s + l.amount, 0)).toBe(100000 + 20000 + 50000 - 10000 - 12000 + 50000);
    expect(lines.map((l) => l.kind)).toEqual(['item', 'item', 'optional', 'discount', 'discount', 'arrears']);
    expect(lines.find((l) => l.kind === 'discount' && l.amount === -12000)).toBeTruthy(); // 10% of the compulsory 120,000 only
    expect(computeBillLines({ items, takenOptionalIds: new Set(), arrears: -5000, discounts: [] }).at(-1)).toMatchObject({ kind: 'arrears', amount: -5000 });
    const capped = computeBillLines({ items, takenOptionalIds: new Set(), arrears: 0, discounts: [{ kind: 'bursary', fixed_amount: 999999, percent: null }] });
    expect(capped.reduce((s, l) => s + l.amount, 0)).toBe(0); // a discount never makes the bill negative
  });

  it('bills the whole term through the API with items, optional items, discounts and arrears (incl. credit)', async () => {
    const o = await as(PHONES.owner);
    // pupil a: paid 30,000 of 80,000 -> arrears 50,000. b: paid nothing -> 80,000. z: overpaid 100,000 -> credit -20,000
    await closeTerm1({ [w.pupils.a]: 30000, [w.pupils.z]: 100000 });
    expect((await o.put(`/api/pupils/${w.pupils.a}/optional-items`).send({ fee_item_ids: [boarding] })).status).toBe(200);
    expect((await o.post(`/api/pupils/${w.pupils.a}/discounts`).send({ kind: 'bursary', fixed_amount: 10000 })).status).toBe(201);
    expect((await o.post(`/api/pupils/${w.pupils.a}/discounts`).send({ kind: 'sibling', percent: 10 })).status).toBe(201);
    const gen = await o.post('/api/bills/generate').send({});
    expect(gen.body).toMatchObject({ created: 3, skipped: 0 });

    expect(await billTotal(w.pupils.a, w.t2)).toBe(120000 + 50000 - 10000 - 12000 + 50000); // 198,000
    const lines = await billLines(w.pupils.a, w.t2);
    expect(lines.at(-1)).toMatchObject({ kind: 'arrears', description: 'Arrears brought forward', amount: 50000 });
    expect(await billTotal(w.pupils.b, w.t2)).toBe(120000 + 80000);
    expect(await billTotal(w.pupils.z, w.t2)).toBe(120000 - 20000);
    expect((await billLines(w.pupils.z, w.t2)).at(-1).amount).toBe(-20000);
    // the balance (charges minus payments) agrees with the latest bill, and arrears are not counted twice
    expect(await balanceOf(w.pupils.a)).toBe(198000);
    expect(await balanceOf(w.pupils.b)).toBe(200000);
    expect(await balanceOf(w.pupils.z)).toBe(100000);
    const st = (await o.get(`/api/pupils/${w.pupils.a}/statement`)).body;
    expect(st.payment_reference).toBe('1001');
    expect(st.balance).toBe(198000);
    expect(st.bills).toHaveLength(2);
  });

  it('money values are whole numbers stored as bigint', async () => {
    const col = (await pool.query(`SELECT table_name, column_name, data_type FROM information_schema.columns
      WHERE table_schema='public' AND ((table_name='payments' AND column_name='amount') OR (table_name='fee_items' AND column_name='amount')
      OR (table_name='bills' AND column_name='total') OR (table_name='bill_lines' AND column_name='amount'))`)).rows;
    expect(col).toHaveLength(4);
    for (const c of col) expect(c.data_type).toBe('bigint');
    const b = await as(PHONES.bursar1);
    for (const amount of [100.5, 0, -50, '5000', null, 1e12]) {
      expect((await b.post(`/api/pupils/${w.pupils.a}/payments`).send({ amount, method: 'cash' })).status).toBe(400);
    }
    expect((await b.post('/api/fee-items').send({ class_id: w.f1, name: 'Odd fee', amount: 10.25 })).status).toBe(400);
    expect((await b.post(`/api/pupils/${w.pupils.a}/payments`).send({ amount: 12345, method: 'cash' })).status).toBe(201);
    expect(typeof (await balanceOf(w.pupils.a))).toBe('number');
  });
});

describe('bill the term', () => {
  it('is idempotent: running it again skips pupils who already have a bill', async () => {
    const o = await as(PHONES.owner);
    expect((await o.post('/api/bills/generate').send({})).body).toMatchObject({ created: 3, skipped: 0 });
    expect((await o.post('/api/bills/generate').send({})).body).toMatchObject({ created: 0, skipped: 3 });
    expect((await pool.query('SELECT COUNT(*)::int AS n FROM bills')).rows[0].n).toBe(3);
    // a pupil admitted later is billed on the next run; the others are untouched
    await pool.query(`INSERT INTO pupils(school_id, campus_id, admission_no, first_name, last_name, sex, stream_id, admitted_on)
      VALUES ($1,$2,'1003','Late','Joiner','male',$3,'2026-11-01')`, [w.sid, w.c1, w.streams.c1f1]);
    expect((await o.post('/api/bills/generate').send({})).body).toMatchObject({ created: 1, skipped: 3 });
  });
  it('a campus user only bills their own campus; left pupils are not billed', async () => {
    const b1 = await as(PHONES.bursar1);
    await pool.query(`UPDATE pupils SET status='left' WHERE id=$1`, [w.pupils.b]);
    expect((await b1.post('/api/bills/generate').send({})).body.created).toBe(1);
    expect((await pool.query('SELECT COUNT(*)::int AS n FROM bills WHERE pupil_id=$1', [w.pupils.z])).rows[0].n).toBe(0);
    expect((await b1.post('/api/bills/generate').send({ campus_id: w.c2 })).status).toBe(403);
  });
  it('a single bill can be regenerated only while it has no payments', async () => {
    const o = await as(PHONES.owner);
    await o.post('/api/bills/generate').send({});
    const bill = (await pool.query('SELECT id FROM bills WHERE pupil_id=$1', [w.pupils.a])).rows[0].id;
    await o.post('/api/fee-items').send({ class_id: w.f1, name: 'Sports levy', amount: 5000 });
    expect((await o.post(`/api/bills/${bill}/regenerate`).send({})).body.total).toBe(125000);
    const pay = await o.post(`/api/pupils/${w.pupils.a}/payments`).send({ amount: 1000, method: 'cash' });
    expect((await o.post(`/api/bills/${bill}/regenerate`).send({})).status).toBe(409);
    await o.post(`/api/payments/${pay.body.payment.id}/void`).send({ reason: 'entered by mistake' });
    expect((await o.post(`/api/bills/${bill}/regenerate`).send({})).status).toBe(200);
  });
});

describe('payments and receipts', () => {
  it('receipt numbers are sequential and unique when 10 payments arrive at once', async () => {
    const b = await as(PHONES.bursar1);
    const targets = [w.pupils.a, w.pupils.b];
    const results = await Promise.all(Array.from({ length: 10 }, (_, i) =>
      b.post(`/api/pupils/${targets[i % 2]}/payments`).send({ amount: 1000 + i, method: i % 2 ? 'airtel_money' : 'cash', reference: i % 2 ? `REF${i}` : undefined })));
    expect(results.map((r) => r.status)).toEqual(Array(10).fill(201));
    const nos = results.map((r) => r.body.payment.receipt_no).sort();
    expect(new Set(nos).size).toBe(10);
    expect(nos).toEqual(Array.from({ length: 10 }, (_, i) => `TS-${String(i + 1).padStart(6, '0')}`));
    expect((await pool.query('SELECT receipt_counter FROM schools')).rows[0].receipt_counter).toBe(10);
  });
  it('rules: amount > 0, reference needed for non-cash, no future dates, overpayment becomes credit, retry with the same client_id is safe', async () => {
    const b = await as(PHONES.bursar1);
    const url = `/api/pupils/${w.pupils.a}/payments`;
    expect((await b.post(url).send({ amount: 5000, method: 'tnm_mpamba' })).status).toBe(400);
    expect((await b.post(url).send({ amount: 5000, method: 'cheque' })).status).toBe(400);
    expect((await b.post(url).send({ amount: 5000, method: 'cash', paid_on: '2026-12-31' })).status).toBe(400);
    const id = '7b0c1f6e-3b1d-4e8e-9a55-0b8d5c1d2e11';
    const first = await b.post(url).send({ amount: 5000, method: 'bank', reference: 'TX1', client_id: id });
    const again = await b.post(url).send({ amount: 5000, method: 'bank', reference: 'TX1', client_id: id });
    expect(first.status).toBe(201);
    expect(again.status).toBe(200);
    expect(again.body.payment.id).toBe(first.body.payment.id);
    expect((await pool.query('SELECT COUNT(*)::int AS n FROM payments')).rows[0].n).toBe(1);
    expect(await balanceOf(w.pupils.a)).toBe(-5000); // nothing billed yet: an overpayment is credit
    const rec = (await b.get(`/api/payments/${first.body.payment.id}`)).body;
    expect(rec.payment_reference).toBe('1001');
    expect(rec.school.name).toBe('Test School');
    const audit = (await pool.query(`SELECT user_id, action, after FROM audit_log WHERE action='payment.create'`)).rows;
    expect(audit).toHaveLength(1);
    expect(audit[0].user_id).toBe(w.users.bursar1);
    expect(audit[0].after.amount).toBe(5000);
  });
  it('voiding needs a reason, removes the payment from balances, keeps the row, and is audited', async () => {
    const o = await as(PHONES.owner);
    await o.post('/api/bills/generate').send({});
    const pay = (await o.post(`/api/pupils/${w.pupils.a}/payments`).send({ amount: 40000, method: 'cash' })).body.payment;
    expect(await balanceOf(w.pupils.a)).toBe(100000 - 40000 + 20000);
    expect((await o.post(`/api/payments/${pay.id}/void`).send({})).status).toBe(400);
    expect((await o.post(`/api/payments/${pay.id}/void`).send({ reason: '  ' })).status).toBe(400);
    const t = await as(PHONES.teacher1);
    expect((await t.post(`/api/payments/${pay.id}/void`).send({ reason: 'teacher try' })).status).toBe(403);
    const v = await o.post(`/api/payments/${pay.id}/void`).send({ reason: 'Wrong pupil' });
    expect(v.status).toBe(200);
    expect(v.body.payment.void_reason).toBe('Wrong pupil');
    expect(await balanceOf(w.pupils.a)).toBe(120000);
    expect((await o.post(`/api/payments/${pay.id}/void`).send({ reason: 'again please' })).status).toBe(409);
    const st = (await o.get(`/api/pupils/${w.pupils.a}/statement`)).body;
    expect(st.payments).toHaveLength(1);
    expect(st.payments[0].voided_at).toBeTruthy();
    const rep = (await o.get('/api/reports/collections')).body;
    expect(rep.today.total).toBe(0);
    const log = (await pool.query(`SELECT before, after FROM audit_log WHERE action='payment.void'`)).rows[0];
    expect(log.before.voided).toBe(false);
    expect(log.after.reason).toBe('Wrong pupil');
  });
});

describe('reports', () => {
  it('defaulters list shows balance and primary guardian phone; collections split by method and campus', async () => {
    const o = await as(PHONES.owner);
    await o.post('/api/bills/generate').send({});
    await o.post(`/api/pupils/${w.pupils.a}/payments`).send({ amount: 120000, method: 'cash' }); // fully paid
    await o.post(`/api/pupils/${w.pupils.b}/payments`).send({ amount: 20000, method: 'airtel_money', reference: 'AM1' });
    await o.post(`/api/pupils/${w.pupils.z}/payments`).send({ amount: 10000, method: 'bank', reference: 'BK1' });
    const d = (await o.get('/api/reports/defaulters')).body;
    expect(d.defaulters.map((x: any) => x.id).sort()).toEqual([w.pupils.b, w.pupils.z].sort());
    expect(d.defaulters.find((x: any) => x.id === w.pupils.b)).toMatchObject({ balance: 100000, guardian_phone: '0991234567' });
    expect(d.total_owed).toBe(210000);
    const c = (await o.get('/api/reports/collections')).body;
    expect(c.today.total).toBe(150000);
    expect(c.term.by_method.map((m: any) => m.method).sort()).toEqual(['airtel_money', 'bank', 'cash']);
    expect(c.today.by_campus.map((x: any) => x.campus_name).sort()).toEqual(['Blantyre', 'Zomba']);
    const b2 = await as(PHONES.bursar2);
    expect((await b2.get('/api/reports/collections')).body.today.total).toBe(10000);
    expect((await b2.get('/api/reports/defaulters')).body.defaulters).toHaveLength(1);
    const home = (await o.get('/api/home')).body;
    expect(home.fees).toMatchObject({ collected_today: 150000, collected_term: 150000, owed: 210000 });
    expect(TODAY).toBe('2026-11-26');
  });
});

describe('fee structure per campus', () => {
  it('head and bursar change only their own campus items; the owner changes any', async () => {
    const allItem = (await pool.query(`SELECT id FROM fee_items WHERE term_id=$1 AND name='Tuition'`, [w.t2])).rows[0].id;
    const z2 = await w.item(w.t2, w.f1, 'Zomba lab', 7000, false, w.c2);
    const b1 = await as(PHONES.bursar1);
    expect((await b1.patch(`/api/fee-items/${allItem}`).send({ amount: 1 })).status).toBe(403);
    expect((await b1.delete(`/api/fee-items/${allItem}`).send({})).status).toBe(403);
    expect((await b1.patch(`/api/fee-items/${z2}`).send({ amount: 1 })).status).toBe(403);
    expect((await b1.delete(`/api/fee-items/${z2}`).send({})).status).toBe(403);
    expect((await b1.post('/api/fee-items').send({ class_id: w.f1, name: 'Everyone fee', amount: 1000, campus_id: null })).status).toBe(403);
    expect((await b1.post('/api/fee-items').send({ class_id: w.f1, name: 'Zomba only', amount: 1000, campus_id: w.c2 })).status).toBe(403);
    const mine = await b1.post('/api/fee-items').send({ class_id: w.f1, name: 'Blantyre lab', amount: 6000, campus_id: w.c1 });
    expect(mine.status).toBe(201);
    expect((await b1.patch(`/api/fee-items/${mine.body.fee_item.id}`).send({ amount: 6500 })).status).toBe(200);
    // the bursar still sees all-campus and own-campus items, but not other campuses'
    const names = (await b1.get('/api/fee-items')).body.fee_items.map((i: any) => i.name);
    expect(names).toContain('Tuition');
    expect(names).toContain('Blantyre lab');
    expect(names).not.toContain('Zomba lab');
    expect((await b1.delete(`/api/fee-items/${mine.body.fee_item.id}`).send({})).status).toBe(200);
    const o = await as(PHONES.owner);
    expect((await o.patch(`/api/fee-items/${allItem}`).send({ amount: 101000 })).status).toBe(200);
    expect((await o.patch(`/api/fee-items/${z2}`).send({ amount: 7500 })).status).toBe(200);
    expect((await o.delete(`/api/fee-items/${z2}`).send({})).status).toBe(200);
    expect((await o.post('/api/fee-items').send({ class_id: w.f1, name: 'Everyone fee', amount: 1000 })).status).toBe(201);
  });
  it('a pupil is billed only the items for their own campus', async () => {
    await w.item(w.t2, w.f1, 'Blantyre lab', 6000, false, w.c1);
    await w.item(w.t2, w.f1, 'Zomba lab', 7000, false, w.c2);
    const o = await as(PHONES.owner);
    await o.post('/api/bills/generate').send({});
    expect(await billTotal(w.pupils.a, w.t2)).toBe(120000 + 6000);
    expect(await billTotal(w.pupils.z, w.t2)).toBe(120000 + 7000);
    expect((await billLines(w.pupils.z, w.t2)).map((l: any) => l.description)).not.toContain('Blantyre lab');
  });
  it('a campus-only optional item is offered only to pupils of that campus', async () => {
    const zb = await w.item(w.t2, w.f1, 'Zomba boarding', 90000, true, w.c2);
    const o = await as(PHONES.owner);
    expect((await o.get(`/api/pupils/${w.pupils.a}/optional-items`)).body.items.map((i: any) => i.id)).not.toContain(zb);
    expect((await o.get(`/api/pupils/${w.pupils.z}/optional-items`)).body.items.map((i: any) => i.id)).toContain(zb);
    expect((await o.put(`/api/pupils/${w.pupils.a}/optional-items`).send({ fee_item_ids: [zb] })).status).toBe(400);
  });
});
