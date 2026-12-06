import { randomUUID } from 'crypto';
import { describe, expect, it } from 'vitest';
import { as, balanceOf, PHONES, pool, TODAY, world } from './helpers';
import { parseCsv, safeCell, toCsv } from '../src/csv';
import { crc32, makeZip, readZip } from '../src/zip';
import { parseStatementAmount, parseStatementDate } from '../src/routes/import';
import { assessment, mark, ts, world2 } from './p2helpers';

const catId = async (agent: any, name = 'Salaries') => (await agent.post('/api/expense-categories').send({ name })).body.category.id as string;

describe('expenses', () => {
  it('records an expense, audits it, and voids it with a reason (never deleted)', async () => {
    const w = await world();
    const b = await as(PHONES.bursar1);
    const cat = await catId(b);
    expect((await b.post('/api/expense-categories').send({ name: 'salaries' })).status).toBe(409); // same name, any case
    const r = await b.post('/api/expenses').send({ category_id: cat, amount: 120000, paid_to: 'Mr Banda', method: 'cash', spent_on: '2026-11-20' });
    expect(r.status).toBe(201);
    expect(r.body.expense).toMatchObject({ amount: 120000, campus_id: w.c1, spent_on: '2026-11-20' });
    expect(typeof r.body.expense.amount).toBe('number');
    expect((await b.post('/api/expenses').send({ category_id: cat, amount: 5000.5, paid_to: 'x', method: 'cash' })).status).toBe(400);
    expect((await b.post('/api/expenses').send({ category_id: cat, amount: 5000, paid_to: 'x', method: 'airtel_money' })).status).toBe(400); // needs a reference
    expect((await b.post('/api/expenses').send({ category_id: cat, amount: 5000, paid_to: 'x', method: 'cash', spent_on: '2027-01-01' })).status).toBe(400);
    const id = r.body.expense.id;
    expect((await b.post(`/api/expenses/${id}/void`).send({ reason: 'x' })).status).toBe(400);
    expect((await b.post(`/api/expenses/${id}/void`).send({ reason: 'Entered twice' })).status).toBe(200);
    expect((await b.post(`/api/expenses/${id}/void`).send({ reason: 'Again please' })).status).toBe(409);
    const list = (await b.get('/api/expenses')).body;
    expect(list.expenses).toHaveLength(1);
    expect(list.expenses[0].voided_at).not.toBeNull();
    expect(list.total).toBe(0);
    expect((await pool.query(`SELECT action FROM audit_log WHERE entity='expense' ORDER BY id`)).rows.map((x) => x.action)).toEqual(['expense.create', 'expense.void']);
  });
  it('scopes by campus: a bursar only sees and voids their own campus; the owner must name a campus', async () => {
    const w = await world();
    const o = await as(PHONES.owner);
    const cat = await catId(o);
    expect((await o.post('/api/expenses').send({ category_id: cat, amount: 1000, paid_to: 'x', method: 'cash' })).status).toBe(400);
    const z = await o.post('/api/expenses').send({ category_id: cat, amount: 1000, paid_to: 'Zomba shop', method: 'cash', campus_id: w.c2 });
    expect(z.status).toBe(201);
    const b1 = await as(PHONES.bursar1);
    expect((await b1.get('/api/expenses')).body.expenses).toHaveLength(0);
    expect((await b1.get(`/api/expenses?campus_id=${w.c2}`)).status).toBe(403);
    expect((await b1.post(`/api/expenses/${z.body.expense.id}/void`).send({ reason: 'not mine' })).status).toBe(404);
    expect((await b1.post('/api/expenses').send({ category_id: cat, amount: 1000, paid_to: 'x', method: 'cash', campus_id: w.c2 })).status).toBe(403);
    expect((await (await as(PHONES.teacher1)).get('/api/expenses')).status).toBe(403);
  });
  it('categories are editable (owner and head), and a switched-off category cannot be used', async () => {
    await world();
    const o = await as(PHONES.owner);
    const cat = await catId(o, 'Fuel');
    expect((await (await as(PHONES.bursar1)).patch(`/api/expense-categories/${cat}`).send({ name: 'Diesel' })).status).toBe(403);
    expect((await o.patch(`/api/expense-categories/${cat}`).send({ name: 'Diesel' })).body.category.name).toBe('Diesel');
    await o.patch(`/api/expense-categories/${cat}`).send({ is_active: false });
    expect((await o.post('/api/expenses').send({ category_id: cat, amount: 10, paid_to: 'x', method: 'cash', campus_id: (await pool.query('SELECT id FROM campuses LIMIT 1')).rows[0].id })).status).toBe(400);
  });
  it('needs the fees module', async () => {
    await world();
    await pool.query(`UPDATE school_modules SET enabled=false WHERE module='fees'`);
    expect((await (await as(PHONES.owner)).get('/api/expenses')).status).toBe(403);
  });
});

describe('cash flow', () => {
  it('money in against money out, by term, month and campus', async () => {
    const w = await world();
    await w.item(w.t2, w.f1, 'Tuition', 100000);
    const o = await as(PHONES.owner);
    await o.post('/api/bills/generate').send({});
    const b1 = await as(PHONES.bursar1);
    await b1.post(`/api/pupils/${w.pupils.a}/payments`).send({ amount: 60000, method: 'cash', paid_on: '2026-10-05' });
    await b1.post(`/api/pupils/${w.pupils.b}/payments`).send({ amount: 40000, method: 'cash', paid_on: '2026-11-05' });
    await (await as(PHONES.bursar2)).post(`/api/pupils/${w.pupils.z}/payments`).send({ amount: 30000, method: 'cash', paid_on: '2026-11-06' });
    const cat = await catId(o);
    const ex = (amount: number, spent_on: string, campus_id: string) => o.post('/api/expenses').send({ category_id: cat, amount, paid_to: 'x', method: 'cash', spent_on, campus_id });
    await ex(25000, '2026-10-10', w.c1); await ex(15000, '2026-11-10', w.c1); await ex(5000, '2026-11-11', w.c2);
    const gone = await ex(99999, '2026-11-12', w.c2);
    await o.post(`/api/expenses/${gone.body.expense.id}/void`).send({ reason: 'mistake' });
    const cf = (await o.get('/api/reports/cash-flow')).body;
    expect(cf).toMatchObject({ money_in: 130000, money_out: 45000, net: 85000 });
    expect(cf.months).toEqual([
      { month: '2026-10', money_in: 60000, money_out: 25000, net: 35000 },
      { month: '2026-11', money_in: 70000, money_out: 20000, net: 50000 },
    ]);
    expect(cf.by_campus.map((x: any) => [x.campus_name, x.money_in, x.money_out])).toEqual([['Blantyre', 100000, 40000], ['Zomba', 30000, 5000]]);
    expect(cf.by_category[0]).toMatchObject({ category_name: 'Salaries', total: 45000 });
    expect(cf.terms.find((t: any) => t.number === 2)).toMatchObject({ money_in: 130000, money_out: 45000 });
    const head = (await (await as(PHONES.head1)).get('/api/reports/cash-flow')).body;
    expect(head).toMatchObject({ money_in: 100000, money_out: 40000 });
    expect(head.by_campus).toHaveLength(1);
    expect((await (await as(PHONES.head1)).get(`/api/reports/cash-flow?campus_id=${w.c2}`)).status).toBe(403);
  });
});

describe('CSV reader and writer', () => {
  it('reads quotes, commas, CRLF, a BOM and line breaks inside quotes', () => {
    const r = parseCsv('﻿Date,Amount,"Details, with comma"\r\n2026-12-01,"5,000","He said ""hi""\nsecond line"\r\n\r\n2026-12-02,100,x\r\n');
    expect(r.rows).toEqual([['Date', 'Amount', 'Details, with comma'], ['2026-12-01', '5,000', 'He said "hi"\nsecond line'], ['2026-12-02', '100', 'x']]);
    expect(parseCsv('a;b;c\n1;2;3').rows[1]).toEqual(['1', '2', '3']);
    expect(parseCsv('a,b\n1,\n,2').rows).toEqual([['a', 'b'], ['1', ''], ['', '2']]);
  });
  it('writes a BOM, CRLF, quotes, and neutralises spreadsheet formulas', () => {
    const out = toCsv(['name', 'n'], [['=HYPERLINK("x")', 5], ['+1', -50], ['a,b', 1], ['@cmd', 2], ['-3', 3], ['plain', 4]]);
    expect(out.charCodeAt(0)).toBe(0xfeff);
    expect(out).toContain('"\'=HYPERLINK(""x"")",5');
    expect(out).toContain("'+1,-50"); // a number keeps its sign; text starting with + is prefixed
    expect(out).toContain('"a,b",1');
    expect(out).toContain("'@cmd,2");
    expect(out).toContain("'-3,3");
    expect(out).toContain('plain,4\r\n');
    expect(safeCell(null)).toBe('');
  });
  it('reads statement dates and amounts', () => {
    expect(parseStatementDate('2026-12-01 10:22:33')).toBe('2026-12-01');
    expect(parseStatementDate('01/12/2026 14:03')).toBe('2026-12-01');
    expect(parseStatementDate('31-02-2026')).toBeNull();
    expect(parseStatementDate('yesterday')).toBeNull();
    expect(parseStatementAmount('MK 45,000.00')).toBe(45000);
    expect(parseStatementAmount('-2,000')).toBe(-2000);
    expect(parseStatementAmount('1.5')).toBeNull();
    expect(parseStatementAmount('abc')).toBeNull();
  });
});

const MAP = { date: 0, amount: 1, reference: 2, txn_id: 3 };
const statement = (rows: string[][]) => ['Date,Amount,Details,Transaction ID', ...rows.map((r) => r.map((c) => (c.includes(',') ? `"${c}"` : c)).join(','))].join('\r\n');

describe('mobile-money statement import', () => {
  it('parses columns, proposes matches, flags unmatched and duplicates, and remembers the mapping', async () => {
    const w = await world();
    await w.item(w.t2, w.f1, 'Tuition', 100000);
    const b1 = await as(PHONES.bursar1);
    await (await as(PHONES.owner)).post('/api/bills/generate').send({});
    await b1.post(`/api/pupils/${w.pupils.b}/payments`).send({ amount: 10000, method: 'airtel_money', reference: 'TXN-OLD' }); // already recorded
    const csv = statement([
      ['2026-11-25', '20,000', 'Fees for 1001 Alice', 'TXN-1'],
      ['2026-11-25', '15000', 'School fees 1002', 'txn-old'],
      ['25/11/2026', '9000', 'Airtime', 'TXN-3'],
      ['2026-11-26', '-500', 'Charge 1001', 'TXN-4'],
      ['2026-11-26', '7000', '1001 again', 'TXN-1'],
      ['2026-11-26', '3000', 'Zuri 2001', 'TXN-5'],
      ['bad date', '100', '1001', 'TXN-6'],
      ['2026-11-26', '4000', '1001 and 1002', 'TXN-7'],
    ]);
    const parsed = await b1.post('/api/import/parse').send({ csv });
    expect(parsed.body).toMatchObject({ columns: ['Date', 'Amount', 'Details', 'Transaction ID'], row_count: 8, mapping: null });
    const m = await b1.post('/api/import/match').send({ csv, mapping: MAP, method: 'airtel_money' });
    const st = m.body.rows.map((r: any) => r.status);
    expect(st).toEqual(['matched', 'duplicate', 'unmatched', 'ignored', 'duplicate', 'unmatched', 'invalid', 'unmatched']);
    expect(m.body.rows[0].pupil).toMatchObject({ admission_no: '1001', name: 'Alice Tester' });
    expect(m.body.rows[5].note).toMatch(/another campus/); // Zuri is on the Zomba campus
    expect(m.body.rows[4].note).toMatch(/twice/);
    expect(m.body.rows[7].note).toMatch(/More than one/);
    expect(m.body.counts).toMatchObject({ matched: 1, duplicate: 2, unmatched: 3, invalid: 1, ignored: 1 });
    expect(await balanceOf(w.pupils.a)).toBe(100000); // nothing recorded yet
    const again = await b1.post('/api/import/parse').send({ csv });
    expect(again.body.mapping).toEqual(MAP);
    expect(again.body.method).toBe('airtel_money');
    const other = await as(PHONES.bursar2);
    expect((await other.post('/api/import/parse').send({ csv })).body.mapping).toEqual(MAP); // per school
  });
  it('records the ticked rows as normal payments with receipts in one go, and a second import of the same file records nothing', async () => {
    const w = await world();
    await w.item(w.t2, w.f1, 'Tuition', 100000);
    await (await as(PHONES.owner)).post('/api/bills/generate').send({});
    const b1 = await as(PHONES.bursar1);
    const rows = [
      { pupil_id: w.pupils.a, amount: 20000, date: '2026-11-25', txn_id: 'TXN-1' },
      { pupil_id: w.pupils.b, amount: 30000, date: '2026-11-24', txn_id: 'TXN-2' },
    ];
    const r = await b1.post('/api/import/commit').send({ method: 'tnm_mpamba', rows });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ recorded: 2, total: 50000, skipped: [] });
    const pays = (await pool.query(`SELECT * FROM payments ORDER BY receipt_no`)).rows;
    expect(pays.map((p) => [p.method, p.reference, p.amount, p.receipt_no])).toEqual([['tnm_mpamba', 'TXN-1', 20000, 'TS-000001'], ['tnm_mpamba', 'TXN-2', 30000, 'TS-000002']]);
    expect(await balanceOf(w.pupils.a)).toBe(80000);
    expect((await pool.query(`SELECT 1 FROM messages WHERE template='payment_receipt'`)).rowCount).toBe(2);
    const dup = await b1.post('/api/import/commit').send({ method: 'tnm_mpamba', rows: [...rows, { pupil_id: w.pupils.a, amount: 1000, date: '2026-11-25', txn_id: 'txn-1' }] });
    expect(dup.body).toMatchObject({ recorded: 0 });
    expect(dup.body.skipped).toHaveLength(3);
    expect((await pool.query('SELECT COUNT(*)::int AS n FROM payments')).rows[0].n).toBe(2);
    expect((await pool.query(`SELECT 1 FROM audit_log WHERE action='import.commit'`)).rowCount).toBe(2);
  });
  it('is all or nothing: a pupil from another campus stops the whole import', async () => {
    const w = await world();
    await w.item(w.t2, w.f1, 'Tuition', 100000);
    await (await as(PHONES.owner)).post('/api/bills/generate').send({});
    const b1 = await as(PHONES.bursar1);
    const r = await b1.post('/api/import/commit').send({ method: 'airtel_money', rows: [
      { pupil_id: w.pupils.a, amount: 1000, date: '2026-11-25', txn_id: 'A1' }, { pupil_id: w.pupils.z, amount: 1000, date: '2026-11-25', txn_id: 'A2' }] });
    expect(r.status).toBe(404);
    expect((await pool.query('SELECT COUNT(*)::int AS n FROM payments')).rows[0].n).toBe(0);
    expect((await b1.post('/api/import/commit').send({ method: 'airtel_money', rows: [{ pupil_id: w.pupils.a, amount: 1000, date: '2099-01-01', txn_id: 'A9' }] })).status).toBe(400);
    expect((await b1.post('/api/import/commit').send({ method: 'cash', rows: [{ pupil_id: w.pupils.a, amount: 1000, date: '2026-11-25', txn_id: 'A9' }] })).status).toBe(400);
  });
  it('refuses a file over 2 MB and teachers', async () => {
    await world();
    const b1 = await as(PHONES.bursar1);
    const big = `Date,Amount,Details,Transaction ID\n${'2026-11-25,100,1001,T\n'.repeat(110000)}`;
    expect(big.length).toBeGreaterThan(2 * 1024 * 1024);
    expect((await b1.post('/api/import/parse').send({ csv: big })).status).toBe(400);
    expect((await b1.post('/api/import/parse').send({ csv: 'a' })).status).toBe(400); // no rows
    expect((await (await as(PHONES.teacher1)).post('/api/import/parse').send({ csv: 'a,b\n1,2' })).status).toBe(403);
  });
});

describe('data export', () => {
  it('pupils CSV: BOM, header, guardians, scoped to the head\'s campus, audited', async () => {
    const w = await world();
    await pool.query(`UPDATE pupils SET notes='=cmd|calc' WHERE id=$1`, [w.pupils.a]);
    const head = await as(PHONES.head1);
    const r = await head.get('/api/export/pupils.csv');
    expect(r.status).toBe(200);
    expect(r.headers['content-type']).toMatch(/text\/csv; charset=utf-8/);
    expect(r.headers['content-disposition']).toMatch(/attachment; filename="pupils-2026-11-26\.csv"/);
    expect(r.text.charCodeAt(0)).toBe(0xfeff);
    expect(r.text).toContain('guardian1_name');
    expect(r.text).toContain('Alice');
    expect(r.text).not.toContain('Zuri'); // other campus
    expect(r.text).toContain("'=cmd|calc");
    expect(r.text).toContain('Parent,0991234567');
    const all = await (await as(PHONES.owner)).get('/api/export/pupils.csv');
    expect(all.text).toContain('Zuri');
    expect((await pool.query(`SELECT after FROM audit_log WHERE action='export.csv' ORDER BY id`)).rows.map((x) => x.after.dataset)).toEqual(['pupils', 'pupils']);
  });
  it('roles: bursar gets fees files only, staff is owner-only, teachers get nothing, module off blocks', async () => {
    const w = await world();
    const b = await as(PHONES.bursar1);
    for (const f of ['bills', 'payments', 'expenses']) expect((await b.get(`/api/export/${f}.csv`)).status, f).toBe(200);
    for (const f of ['pupils', 'attendance', 'results', 'staff']) expect((await b.get(`/api/export/${f}.csv?term_id=${w.t2}`)).status, f).toBe(403);
    expect((await (await as(PHONES.head1)).get('/api/export/staff.csv')).status).toBe(403);
    expect((await (await as(PHONES.teacher1)).get('/api/export/pupils.csv')).status).toBe(403);
    expect((await (await as(PHONES.head1)).get('/api/export/nothing.csv')).status).toBe(404);
    expect((await b.get('/api/export/all.zip')).status).toBe(403);
    expect((await b.get('/api/export/datasets')).body.datasets.map((d: any) => d.key)).toEqual(['bills', 'payments', 'expenses']);
    await pool.query(`UPDATE school_modules SET enabled=false WHERE module='fees'`);
    expect((await b.get('/api/export/payments.csv')).status).toBe(403);
  });
  it('staff CSV has no password hashes; payments CSV keeps voided rows marked', async () => {
    const w = await world();
    await w.item(w.t2, w.f1, 'Tuition', 100000);
    const o = await as(PHONES.owner);
    await o.post('/api/bills/generate').send({});
    const pay = await (await as(PHONES.bursar1)).post(`/api/pupils/${w.pupils.a}/payments`).send({ amount: 5000, method: 'cash' });
    await (await as(PHONES.bursar1)).post(`/api/payments/${pay.body.payment.id}/void`).send({ reason: 'Wrong pupil' });
    const staff = (await o.get('/api/export/staff.csv')).text;
    expect(staff).toContain('User owner');
    expect(staff).not.toMatch(/\$2[aby]\$|password|hash/i);
    const p = (await o.get('/api/export/payments.csv')).text;
    expect(p).toContain('voided');
    expect(p).toContain('Wrong pupil');
    expect((await o.get('/api/export/bills.csv')).text).toContain('100000');
  });
  it('attendance CSV takes a date range; results CSV takes a term', async () => {
    const w = await world2();
    const t = await as(PHONES.teacher1);
    await t.post('/api/attendance').send({ stream_id: w.streams.c1f1, date: TODAY, rows: [{ client_uuid: randomUUID(), pupil_id: w.pupils.a, status: 'absent', client_ts: ts() }] });
    const head = await as(PHONES.head1);
    expect((await head.get(`/api/export/attendance.csv?from=${TODAY}&to=${TODAY}`)).text).toContain('absent');
    expect((await head.get('/api/export/attendance.csv?from=2026-01-01&to=2026-01-31')).text.split('\r\n').filter(Boolean)).toHaveLength(1);
    expect((await head.get('/api/export/attendance.csv?from=2026-02-01&to=2026-01-01')).status).toBe(400);
    const a = await assessment(w, w.sEng, 'Test 1', 100, 100);
    await mark(a, w.pupils.a, 80);
    const res = (await head.get(`/api/export/results.csv?term_id=${w.t2}`)).text;
    expect(res).toContain('English %');
    expect(res).toContain('Alice');
    expect((await head.get('/api/export/results.csv')).status).toBe(400);
  });
  it('the owner downloads everything as a ZIP that reads back with matching CRCs', async () => {
    const w = await world2();
    const a = await assessment(w, w.sEng, 'Test 1', 100, 100);
    await mark(a, w.pupils.a, 80);
    const o = await as(PHONES.owner);
    const r = await o.get('/api/export/all.zip').buffer(true).parse((res, cb) => { const c: Buffer[] = []; res.on('data', (d: Buffer) => c.push(d)); res.on('end', () => cb(null, Buffer.concat(c))); });
    expect(r.status).toBe(200);
    expect(r.headers['content-type']).toBe('application/zip');
    expect(r.headers['content-disposition']).toMatch(/school-data-2026-11-26\.zip/);
    const buf = r.body as Buffer;
    expect(buf.readUInt32LE(0)).toBe(0x04034b50);
    const files = readZip(buf);
    const names = files.map((f) => f.name);
    expect(names).toEqual(expect.arrayContaining(['pupils.csv', 'bills.csv', 'payments.csv', 'expenses.csv', 'attendance.csv', 'staff.csv', 'README.txt']));
    expect(names.some((n) => /^results-2026-term-2\.csv$/.test(n))).toBe(true);
    expect(files.every((f) => f.crcOk)).toBe(true);
    const pupils = files.find((f) => f.name === 'pupils.csv')!.data.toString('utf8');
    expect(pupils.charCodeAt(0)).toBe(0xfeff);
    expect(pupils).toContain('Zuri'); // all campuses
    expect(files.find((f) => f.name === 'staff.csv')!.data.toString()).not.toMatch(/\$2[aby]\$/);
    expect((await pool.query(`SELECT 1 FROM audit_log WHERE action='export.zip'`)).rowCount).toBe(1);
  });
  it('the zip writer matches a known CRC and handles accents', () => {
    expect(crc32(Buffer.from('123456789'))).toBe(0xcbf43926);
    const z = readZip(makeZip([{ name: 'Mwanaasi-é.csv', data: 'é,1' }, { name: 'empty.txt', data: '' }]));
    expect(z.map((f) => [f.name, f.data.toString(), f.crcOk])).toEqual([['Mwanaasi-é.csv', 'é,1', true], ['empty.txt', '', true]]);
  });
});

describe('head and owner dashboard', () => {
  it('shows today, fees, results and alerts; the owner sees every campus, the head one', async () => {
    const w = await world2();
    await w.item(w.t2, w.f1, 'Tuition', 100000);
    const o = await as(PHONES.owner);
    await o.post('/api/bills/generate').send({});
    await (await as(PHONES.bursar1)).post(`/api/pupils/${w.pupils.a}/payments`).send({ amount: 40000, method: 'cash', paid_on: TODAY });
    const a = await assessment(w, w.sEng, 'Test 1', 100, 100);
    await mark(a, w.pupils.a, 80); await mark(a, w.pupils.b, 60);
    const t = await as(PHONES.teacher1);
    await t.post('/api/attendance').send({ stream_id: w.streams.c1f1, date: TODAY, rows: [
      { client_uuid: randomUUID(), pupil_id: w.pupils.a, status: 'present', client_ts: ts() },
      { client_uuid: randomUUID(), pupil_id: w.pupils.b, status: 'absent', client_ts: ts() },
      { client_uuid: randomUUID(), pupil_id: w.pupils.c, status: 'late', client_ts: ts() }] });
    await pool.query(`UPDATE messages SET status='failed'`);
    const d = (await o.get('/api/dashboard')).body;
    expect(d.campuses.map((c: any) => c.name)).toEqual(['Blantyre', 'Zomba']);
    expect(d.today_section).toMatchObject({ attendance_percent: 66.7, marked: 3, absent: 1, school_day: true });
    expect(d.today_section.registers_missing.map((x: any) => `${x.name} ${x.campus_name}`)).toEqual(['Form 1 A Zomba']);
    expect(d.fees_section).toMatchObject({ billed: 400000, collected: 40000, owed: 360000, collected_today: 40000 });
    expect(d.fees_section.by_method).toEqual([{ method: 'cash', total: 40000, count: 1 }]);
    expect(d.campuses[0].fees).toMatchObject({ billed: 300000, collected: 40000, owed: 260000 });
    expect(d.campuses[1].fees).toMatchObject({ billed: 100000, collected: 0 });
    expect(d.results_section.streams[0]).toMatchObject({ mean: 70 });
    expect(d.messages_section.failed).toBe(1);
    expect(d.alerts.some((x: any) => x.kind === 'messages')).toBe(true);
    // 10:00 on a Thursday and Zomba has not taken its register
    expect(d.alerts.some((x: any) => x.kind === 'registers')).toBe(true);
    const zomba = (await o.get(`/api/dashboard?campus_id=${w.c2}`)).body;
    expect(zomba.campuses).toHaveLength(1);
    expect(zomba.fees_section.billed).toBe(100000);
    const head = (await (await as(PHONES.head1)).get('/api/dashboard')).body;
    expect(head.campuses.map((c: any) => c.name)).toEqual(['Blantyre']);
    expect(head.fees_section.billed).toBe(300000);
    expect((await (await as(PHONES.head1)).get(`/api/dashboard?campus_id=${w.c2}`)).status).toBe(403);
    expect((await (await as(PHONES.bursar1)).get('/api/dashboard')).status).toBe(403);
    expect((await (await as(PHONES.teacher1)).get('/api/dashboard')).status).toBe(403);
  });
  it('leaves out the sections of modules that are switched off', async () => {
    await world();
    await pool.query(`UPDATE school_modules SET enabled=false WHERE module IN ('fees','marks','messages')`);
    const d = (await (await as(PHONES.owner)).get('/api/dashboard')).body;
    expect(d.fees_section).toBeUndefined();
    expect(d.results_section).toBeUndefined();
    expect(d.messages_section).toBeUndefined();
    expect(d.today_section).toBeDefined();
  });
  it('flags a stream whose class mean fell, and families who owe more than at the start of the term', async () => {
    const w = await world2();
    await w.item(w.t1, w.f1, 'Tuition', 100000);
    await w.item(w.t2, w.f1, 'Tuition', 100000);
    const o = await as(PHONES.owner);
    await pool.query('UPDATE terms SET is_current=false'); await pool.query('UPDATE terms SET is_current=true WHERE id=$1', [w.t1]);
    await o.post('/api/bills/generate').send({});
    await pool.query('UPDATE terms SET is_current=false'); await pool.query('UPDATE terms SET is_current=true WHERE id=$1', [w.t2]);
    await o.post('/api/bills/generate').send({});
    const t1a = await assessment(w, w.sEng, 'T1', 100, 100, w.t1);
    const t2a = await assessment(w, w.sEng, 'T2', 100, 100, w.t2);
    await mark(t1a, w.pupils.a, 80); await mark(t2a, w.pupils.a, 50);
    const d = (await o.get('/api/dashboard')).body;
    expect(d.results_section.biggest_drop).toMatchObject({ name: 'Form 1 A', change: -30 });
    const rose = d.alerts.find((x: any) => x.kind === 'balance_rose');
    expect(rose.title).toMatch(/families owe more/);
  });
});
