import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import { pool } from './db';
import { migrate } from './migrate';
import { addDays, todayStr } from './util';
import { tx } from './http';
import { billTerm } from './billing';
import { recordPayment } from './payments';
import { seedPhase2 } from './seedPhase2';
import { seedPhase3 } from './seedPhase3';

// DEMO DATA ONLY: every name, phone number and amount below is invented.
const FIRST_M = ['Chikondi', 'Kondwani', 'Limbani', 'Mphatso', 'Yamikani', 'Thandizo', 'Wezi', 'Dalitso', 'Gift', 'Blessings', 'Chisomo', 'Patrick', 'Innocent', 'Lameck', 'Stanley'];
const FIRST_F = ['Tadala', 'Thoko', 'Chimwemwe', 'Grace', 'Madalitso', 'Patuma', 'Fatsani', 'Towera', 'Memory', 'Esther', 'Mercy', 'Loveness', 'Chifundo', 'Tiyamike', 'Naomi'];
const LAST = ['Banda', 'Phiri', 'Mwale', 'Kamanga', 'Chirwa', 'Nyirenda', 'Gondwe', 'Msiska', 'Kumwenda', 'Tembo', 'Zulu', 'Salima', 'Lungu', 'Mkandawire', 'Chavula', 'Mhone', 'Jere', 'Kachingwe'];
const RELATION = ['Mother', 'Father', 'Guardian', 'Aunt', 'Uncle'];
const METHODS = ['cash', 'airtel_money', 'tnm_mpamba', 'bank'] as const;
const FEES: Record<string, number> = { 'Form 1': 120000, 'Form 2': 125000, 'Form 3': 135000, 'Form 4': 145000 };

const pw = () => crypto.randomBytes(9).toString('base64url');

function appendCreds(rows: string[]) {
  if (!rows.length) return;
  const out = path.resolve(__dirname, '../SEED_CREDENTIALS.local.md');
  const cur = fs.existsSync(out) ? fs.readFileSync(out, 'utf8').replace(/\n*$/, '\n') : '| Name | Role | Campus | Phone | Password |\n|---|---|---|---|---|\n';
  fs.writeFileSync(out, cur + rows.join('\n') + '\n');
  console.log(`New demo logins appended to ${out}`);
}

async function main() {
  if (process.env.NODE_ENV === 'production') throw new Error('The demo seed refuses to run in production');
  await migrate(pool);
  const existing = (await pool.query('SELECT COUNT(*)::int AS n FROM schools')).rows[0].n;
  if (existing > 0) {
    // Additive: Phase 2 demo data is added to the existing school when it is missing. Existing logins and passwords are not touched.
    if (process.argv.includes('--if-empty')) { console.log('Database already has a school; seed skipped (--if-empty).'); return; }
    const school = (await pool.query('SELECT id FROM schools ORDER BY created_at LIMIT 1')).rows[0];
    const more = await tx((c) => seedPhase2(c, school.id));
    appendCreds(more);
    await tx((c) => seedPhase3(c, school.id));
    return;
  }
  const today = todayStr();
  const creds: string[] = [];
  let schoolId = '';

  await tx(async (c) => {
    const school = (await c.query(
      `INSERT INTO schools(name, motto, level, receipt_prefix, is_demo) VALUES ('Demo Academy','Learning for life (demo)','secondary','DA',true) RETURNING id`)).rows[0];
    const sid: string = school.id;
    schoolId = sid;
    for (const m of ['fees', 'attendance', 'marks', 'messages']) {
      await c.query('INSERT INTO school_modules(school_id, module, enabled) VALUES ($1,$2,$3)', [sid, m, m === 'fees']);
    }
    const campus: string[] = [];
    for (const [name, loc] of [['Blantyre', 'Blantyre (demo)'], ['Zomba', 'Zomba (demo)']]) {
      campus.push((await c.query('INSERT INTO campuses(school_id, name, location) VALUES ($1,$2,$3) RETURNING id', [sid, name, loc])).rows[0].id);
    }

    // staff: [name, phone, role, campus index | null]
    const staff: [string, string, string, number | null][] = [
      ['Demo Owner', '0999000101', 'owner', null],
      ['Demo Head Blantyre', '0999000102', 'head', 0],
      ['Demo Bursar Blantyre', '0999000103', 'bursar', 0],
      ['Demo Teacher Blantyre', '0999000104', 'teacher', 0],
      ['Demo Bursar Zomba', '0999000105', 'bursar', 1],
    ];
    let owner = '';
    for (const [name, phone, role, ci] of staff) {
      const password = pw();
      const id = (await c.query('INSERT INTO users(school_id, campus_id, full_name, phone, password_hash, role, is_demo) VALUES ($1,$2,$3,$4,$5,$6,true) RETURNING id',
        [sid, ci === null ? null : campus[ci], name, phone, bcrypt.hashSync(password, 10), role])).rows[0].id;
      if (role === 'owner') owner = id;
      creds.push(`| ${name} | ${role} | ${ci === null ? 'all campuses' : ['Blantyre', 'Zomba'][ci]} | ${phone} | ${password} |`);
    }

    // academic year: Term 1 is over, Term 2 is running now, Term 3 is ahead
    const year = (await c.query(`INSERT INTO academic_years(school_id, name, start_date, end_date) VALUES ($1,$2,$3,$4) RETURNING id`,
      [sid, `${today.slice(0, 4)} school year`, addDays(today, -150), addDays(today, 180)])).rows[0].id;
    const termDates: [number, string, string, boolean][] = [
      [1, addDays(today, -150), addDays(today, -45), false],
      [2, addDays(today, -30), addDays(today, 60), true],
      [3, addDays(today, 95), addDays(today, 180), false],
    ];
    const term: string[] = [];
    for (const [n, s, e, cur] of termDates) {
      term.push((await c.query('INSERT INTO terms(school_id, academic_year_id, number, start_date, end_date, is_current) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id',
        [sid, year, n, s, e, cur])).rows[0].id);
    }

    const cls: string[] = [];
    const clsNames = Object.keys(FEES);
    for (const [i, name] of clsNames.entries()) {
      cls.push((await c.query(`INSERT INTO classes(school_id, name, level, sort_order) VALUES ($1,$2,'secondary',$3) RETURNING id`, [sid, name, i + 1])).rows[0].id);
    }
    // streams[campusIdx][classIdx][A,B]
    const streams: string[][][] = [[], []];
    for (let ci = 0; ci < 2; ci++) {
      for (let k = 0; k < 4; k++) {
        streams[ci][k] = [];
        for (const sn of ['A', 'B']) {
          streams[ci][k].push((await c.query('INSERT INTO streams(school_id, campus_id, class_id, name) VALUES ($1,$2,$3,$4) RETURNING id', [sid, campus[ci], cls[k], sn])).rows[0].id);
        }
      }
    }

    // fee structure for Term 1 and Term 2
    const optional: Record<string, string[]> = {}; // `${termIdx}:${classIdx}` -> [boarding id, transport id]
    for (const ti of [0, 1]) {
      for (const [k, name] of clsNames.entries()) {
        const ins = async (n: string, amount: number, opt: boolean, campusId: string | null = null) =>
          (await c.query('INSERT INTO fee_items(school_id, term_id, class_id, campus_id, name, amount, optional) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id', [sid, term[ti], cls[k], campusId, n, amount, opt])).rows[0].id as string;
        await ins('Tuition', FEES[name], false);
        await ins('Development fund', 15000, false);
        await ins('Exam fee', 10000, false);
        optional[`${ti}:${k}`] = [await ins('Boarding', 90000, true, campus[1]), await ins('Transport', 30000, true)];
      }
    }

    // 60 pupils: 30 per campus, spread over Forms 1-4 and streams A/B
    const pupils: { id: string; ci: number; k: number; n: number }[] = [];
    for (let n = 0; n < 60; n++) {
      const ci = n % 2, k = Math.floor(n / 2) % 4, si = Math.floor(n / 8) % 2;
      const male = n % 3 !== 0;
      const first = (male ? FIRST_M : FIRST_F)[(n * 7) % 15];
      const last = LAST[(n * 5 + k) % LAST.length];
      const adm = String(1001 + n);
      const p = (await c.query(
        `INSERT INTO pupils(school_id, campus_id, admission_no, first_name, last_name, sex, date_of_birth, stream_id, admitted_on)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
        [sid, campus[ci], adm, first, last, male ? 'male' : 'female', `${2007 + (3 - k) - (n % 2)}-0${1 + (n % 9)}-1${n % 9}`, streams[ci][k][si], addDays(today, -600)])).rows[0];
      pupils.push({ id: p.id, ci, k, n });
      const nGuard = n % 4 === 0 ? 2 : 1;
      for (let g = 0; g < nGuard; g++) {
        const gid = (await c.query('INSERT INTO guardians(school_id, name, phone, relationship) VALUES ($1,$2,$3,$4) RETURNING id', [
          sid, `${g === 0 ? FIRST_F[(n * 3) % 15] : FIRST_M[(n * 2) % 15]} ${last}`,
          `${n % 3 === 0 ? '088' : '099'}${String(1000000 + n * 11 + g * 500).slice(1).padStart(7, '0')}`,
          RELATION[(n + g) % 5]])).rows[0].id;
        await c.query('INSERT INTO pupil_guardians(pupil_id, guardian_id, is_primary) VALUES ($1,$2,$3)', [p.id, gid, g === 0]);
      }
    }

    // optional items and discounts, both terms
    for (const p of pupils) {
      for (const ti of [0, 1]) {
        if (p.n % 4 === 1) await c.query('INSERT INTO pupil_fee_items(pupil_id, fee_item_id) VALUES ($1,$2)', [p.id, optional[`${ti}:${p.k}`][0]]); // boarding
        if (p.n % 5 === 2) await c.query('INSERT INTO pupil_fee_items(pupil_id, fee_item_id) VALUES ($1,$2)', [p.id, optional[`${ti}:${p.k}`][1]]); // transport
      }
    }
    const disc = async (pupilN: number, kind: string, fixed: number | null, pct: number | null, note: string) => {
      for (const ti of [0, 1]) {
        await c.query('INSERT INTO pupil_discounts(school_id, pupil_id, term_id, kind, fixed_amount, percent, note) VALUES ($1,$2,$3,$4,$5,$6,$7)',
          [sid, pupils[pupilN].id, term[ti], kind, fixed, pct, note]);
      }
    };
    await disc(4, 'bursary', 50000, null, 'Demo bursary');
    await disc(9, 'sibling', null, 10, 'Second child');
    await disc(14, 'staff', null, 25, 'Staff child');
    await disc(21, 'bursary', 30000, null, 'Demo bursary');

    // Term 1: billed, then partly paid so that arrears exist
    const payFor = async (p: { id: string; ci: number }, ti: number, amount: number, i: number, paidOn: string) => {
      const method = METHODS[i % 4];
      await recordPayment(c, {
        schoolId: sid, campusId: campus[p.ci], pupilId: p.id, termId: term[ti], amount, method,
        reference: method === 'cash' ? null : `${method === 'bank' ? 'BK' : method === 'airtel_money' ? 'AM' : 'MP'}${String(700000 + i * 37)}`, paidOn, userId: owner,
      });
    };
    await billTerm(c, { schoolId: sid, termId: term[0], campusId: null, userId: owner });
    const bal = async (pid: string) => Number((await c.query('SELECT charges - paid AS b FROM pupil_balances WHERE pupil_id=$1', [pid])).rows[0].b);
    for (const p of pupils) {
      const owe = await bal(p.id);
      const pattern = p.n % 6; // 0,1,2: paid in full; 3: three quarters; 4: half; 5: nothing
      if (pattern <= 2) { await payFor(p, 0, owe, p.n, addDays(today, -120 + (p.n % 20))); continue; }
      if (pattern === 3) await payFor(p, 0, Math.floor(owe * 0.75 / 1000) * 1000, p.n, addDays(today, -100));
      if (pattern === 4) await payFor(p, 0, Math.floor(owe * 0.5 / 1000) * 1000, p.n, addDays(today, -90));
    }

    // Term 2 becomes the running term, is billed (arrears carried forward), and some families have paid
    await billTerm(c, { schoolId: sid, termId: term[1], campusId: null, userId: owner });
    for (const p of pupils) {
      const owe = await bal(p.id);
      if (p.n % 7 === 6 || owe <= 0) continue;
      const share = [1, 0.6, 0.4, 1][p.n % 4];
      const amount = Math.max(1000, Math.floor((owe * share) / 1000) * 1000);
      await payFor(p, 1, amount, p.n + 100, p.n % 5 === 0 ? today : addDays(today, -(p.n % 25)));
    }
    // one family overpaid (becomes credit)
    await payFor(pupils[2], 1, 400000, 1, today);
  });

  const more = await tx((c) => seedPhase2(c, schoolId));
  creds.push(...more);
  await tx((c) => seedPhase3(c, schoolId));
  const out = path.resolve(__dirname, '../SEED_CREDENTIALS.local.md');
  fs.writeFileSync(out, [
    '# Demo logins (generated by the seed; demo data only; gitignored)',
    '',
    '| Name | Role | Campus | Phone | Password |', '|---|---|---|---|---|', ...creds, '',
  ].join('\n'));
  console.log(`Seeded Demo Academy. Logins written to ${out}`);
}

main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => pool.end());
