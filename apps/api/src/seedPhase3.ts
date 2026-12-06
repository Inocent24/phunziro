import { PoolClient } from 'pg';
import { addDays, todayStr } from './util';

// DEMO DATA ONLY: invented. Additive and safe to run again (it skips when the school already has message credits recorded).
const CATEGORIES = ['Salaries', 'Utilities', 'Stationery and supplies', 'Maintenance and repairs', 'Transport and fuel', 'Food and boarding', 'Other'];
// [days ago, category, amount (MK), paid to, method, campus index]
const EXPENSES: [number, string, number, string, string, number][] = [
  [58, 'Salaries', 1450000, 'Staff payroll (Blantyre)', 'bank', 0], [57, 'Salaries', 980000, 'Staff payroll (Zomba)', 'bank', 1],
  [55, 'Utilities', 86000, 'ESCOM', 'airtel_money', 0], [54, 'Utilities', 52000, 'Zomba Water Board', 'tnm_mpamba', 1],
  [50, 'Stationery and supplies', 64500, 'Chancellor Stationers', 'cash', 0], [47, 'Food and boarding', 210000, 'Mapanga Grocers', 'cash', 1],
  [45, 'Maintenance and repairs', 38000, 'Repairs: classroom door', 'cash', 0], [41, 'Transport and fuel', 72000, 'Total Filling Station', 'cash', 0],
  [36, 'Utilities', 91000, 'ESCOM', 'airtel_money', 0], [33, 'Food and boarding', 188000, 'Mapanga Grocers', 'cash', 1],
  [29, 'Salaries', 1450000, 'Staff payroll (Blantyre)', 'bank', 0], [28, 'Salaries', 980000, 'Staff payroll (Zomba)', 'bank', 1],
  [24, 'Stationery and supplies', 41200, 'Exam paper and printing', 'cash', 1], [21, 'Maintenance and repairs', 125000, 'Roof repairs, hall', 'bank', 1],
  [18, 'Transport and fuel', 55000, 'Total Filling Station', 'cash', 1], [14, 'Utilities', 47500, 'Zomba Water Board', 'tnm_mpamba', 1],
  [10, 'Food and boarding', 196000, 'Mapanga Grocers', 'cash', 1], [7, 'Stationery and supplies', 28800, 'Chalk and markers', 'cash', 0],
  [4, 'Other', 15000, 'Sports day refreshments', 'cash', 0], [2, 'Maintenance and repairs', 33500, 'Plumbing, girls toilets', 'cash', 0],
];

export async function seedPhase3(c: PoolClient, schoolId: string, log: (m: string) => void = console.log) {
  const sid = schoolId;
  if ((await c.query('SELECT 1 FROM message_credit_ledger WHERE school_id=$1 LIMIT 1', [sid])).rowCount) { log('Phase 3 demo data already present; skipped.'); return; }
  const today = todayStr();
  const owner = (await c.query(`SELECT id FROM users WHERE school_id=$1 AND role='owner' ORDER BY created_at LIMIT 1`, [sid])).rows[0]?.id as string | undefined;
  const campuses = (await c.query('SELECT id, name FROM campuses WHERE school_id=$1 ORDER BY name', [sid])).rows;
  if (!owner || !campuses.length) return;

  // messages module on, the school pays by credits (500 to start)
  await c.query(`INSERT INTO school_modules(school_id, module, enabled) VALUES ($1,'messages',true) ON CONFLICT (school_id, module) DO UPDATE SET enabled=true`, [sid]);
  await c.query(`INSERT INTO message_settings(school_id, billing_mode, send_receipts, send_absence_alerts) VALUES ($1,'credits',true,false) ON CONFLICT (school_id) DO UPDATE SET billing_mode='credits'`, [sid]);
  await c.query(`INSERT INTO message_credit_ledger(school_id, amount, reason, note) VALUES ($1,500,'top_up','Demo starting credit')`, [sid]);

  // some guardians have WhatsApp (about a third); one has asked for no messages
  await c.query(`UPDATE guardians SET has_whatsapp = true WHERE school_id=$1 AND (right(phone,1))::int IN (0,3,6)`, [sid]);
  await c.query(`UPDATE guardians SET messages_opt_out = true WHERE id = (SELECT id FROM guardians WHERE school_id=$1 AND NOT has_whatsapp ORDER BY phone LIMIT 1 OFFSET 4)`, [sid]);

  // a few messages in each state, as the log driver would have left them
  const pupils = (await c.query(
    `SELECT p.id, p.campus_id, p.first_name, p.admission_no, g.id AS gid, g.phone, g.has_whatsapp, (b.charges - b.paid) AS balance
     FROM pupils p JOIN pupil_guardians pg ON pg.pupil_id=p.id AND pg.is_primary JOIN guardians g ON g.id=pg.guardian_id JOIN pupil_balances b ON b.pupil_id=p.id
     WHERE p.school_id=$1 AND p.status='active' AND NOT g.messages_opt_out AND b.charges - b.paid > 0 ORDER BY p.admission_no LIMIT 12`, [sid])).rows;
  const batch = '00000000-0000-4000-8000-000000000301';
  for (const [i, p] of pupils.entries()) {
    const channel = p.has_whatsapp ? 'whatsapp' : 'sms';
    const body = `Demo Academy: ${p.first_name} owes MK ${Number(p.balance).toLocaleString('en-US')} for fees. Pay with admission no ${p.admission_no}.`;
    const status = i < 8 ? 'sent' : i < 10 ? 'failed' : 'queued';
    const when = new Date(Date.now() - (i + 1) * 3600_000);
    await c.query(
      `INSERT INTO messages(school_id, campus_id, pupil_id, guardian_id, batch_id, to_phone, channel, template, body, segments, status, attempts, error, provider, provider_id,
         est_cost_tambala, cost_tambala, credits_charged, next_attempt_at, sent_at, created_by, created_at, dedupe_key)
       VALUES ($1,$2,$3,$4,$5,$6,$7,'fee_reminder',$8,1,$9,$10,$11,$12,$13,$14,$15,0,$16,$17,$18,$19,$20)`,
      [sid, p.campus_id, p.id, p.gid, batch, p.phone, channel, body, status, status === 'queued' ? 0 : status === 'failed' ? 3 : 1,
        status === 'failed' ? 'Demo: the provider did not answer' : null, status === 'queued' ? null : 'log', status === 'sent' ? `log-demo-${i}` : null,
        channel === 'sms' ? 2100 : 700, status === 'sent' ? (channel === 'sms' ? 2100 : 700) : null,
        status === 'queued' ? new Date(Date.now() + 86400_000) : when, status === 'sent' ? when : null, owner, when, `seed:${i}:${p.id}`]);
  }

  // expenses over about two months
  const cat = new Map<string, string>();
  for (const n of CATEGORIES) cat.set(n, (await c.query('INSERT INTO expense_categories(school_id, name) VALUES ($1,$2) ON CONFLICT DO NOTHING RETURNING id', [sid, n])).rows[0]?.id
    ?? (await c.query('SELECT id FROM expense_categories WHERE school_id=$1 AND lower(name)=lower($2)', [sid, n])).rows[0].id);
  const bursars = (await c.query(`SELECT id, campus_id FROM users WHERE school_id=$1 AND role='bursar'`, [sid])).rows;
  for (const [i, [ago, category, amount, paidTo, method, ci]] of EXPENSES.entries()) {
    const campus = campuses[Math.min(ci, campuses.length - 1)];
    const by = bursars.find((b) => b.campus_id === campus.id)?.id ?? owner;
    await c.query(
      `INSERT INTO expenses(school_id, campus_id, category_id, spent_on, amount, paid_to, method, reference, recorded_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [sid, campus.id, cat.get(category), addDays(today, -ago), amount, paidTo, method, method === 'cash' ? null : `DEMO-${1000 + i}`, by]);
  }

  // an instalment plan on the running term: three instalments, no dates
  const term = (await c.query('SELECT id FROM terms WHERE school_id=$1 AND is_current', [sid])).rows[0];
  if (term) {
    const plan = (await c.query('INSERT INTO instalment_plans(school_id, term_id, created_by) VALUES ($1,$2,$3) ON CONFLICT (term_id) DO NOTHING RETURNING id', [sid, term.id, owner])).rows[0];
    if (plan) for (const seq of [1, 2, 3]) await c.query('INSERT INTO instalments(plan_id, seq) VALUES ($1,$2)', [plan.id, seq]);
  }
  log(`Phase 3 demo data added: messages module on (500 credits), ${pupils.length} demo messages, ${EXPENSES.length} expenses, a 3-instalment plan.`);
}
